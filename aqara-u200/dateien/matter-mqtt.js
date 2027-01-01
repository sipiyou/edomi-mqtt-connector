// Matter <-> MQTT fuer das Tuerschloss. Befehle nur ueber BASE/set (Broker-ACL: nur Benutzer "edomi" darf dort senden).
// Erlaubt: "lock" und "unlock" (Riegel auf, ohne Falle zu ziehen). Gespeicherte (retained) Befehle werden verworfen.
// Einstellungen in /etc/matter-mqtt.env: MQTT_URL, MQTT_USER, MQTT_PASS, NODE_ID; optional TOPIC, MATTER_URL
const WebSocket = require("ws"), mqtt = require("mqtt");
const MATTER = process.env.MATTER_URL || "ws://127.0.0.1:5580/ws";
const BROKER = process.env.MQTT_URL;
const NODE = Number(process.env.NODE_ID), BASE = process.env.TOPIC || "matter/tuerschloss";
const A = { lock: "1/257/0", batt: "2/47/12", volt: "2/47/11", warn: "2/47/14" };
if (!BROKER || !NODE) { console.error("MQTT_URL und NODE_ID muessen in /etc/matter-mqtt.env stehen"); process.exit(1); }
const TZ = process.env.ZEITZONE || "Europe/Berlin";
const attr = {};
let lastEvent = "";
let available = false, ws, last = "", lastAvail = "", alive;

const client = mqtt.connect(BROKER, { clientId: "matter-mqtt", username: process.env.MQTT_USER, password: process.env.MQTT_PASS,
  reconnectPeriod: 5000, will: { topic: BASE + "/erreichbar", payload: "0", retain: true, qos: 1 } });
client.on("connect", () => { console.log("MQTT verbunden"); last = lastAvail = ""; publish(); client.subscribe(BASE + "/set", { qos: 0 }, (e, g) => console.log("Befehlskanal", e || !g || g.some(x => x.qos > 2) ? "FEHLER" : "bereit")); });
client.on("message", onCommand);
client.on("error", e => console.log("MQTT-Fehler:", e.message));

function publish() {
  if (!client.connected) return;
  const a = available ? "1" : "0";
  if (a !== lastAvail) { client.publish(BASE + "/erreichbar", a, { retain: true, qos: 1 }); lastAvail = a; console.log("erreichbar", a); }
  const l = attr[A.lock];
  if (!available || l === undefined || l === null) return;      // letzten Stand stehen lassen
  const s = { zustand: l, verriegelt: l === 1 ? 1 : 0 };        // 0 nicht ganz zu, 1 zu, 2 auf, 3 Falle gezogen
  if (attr[A.batt] != null) s.akku = Math.round(attr[A.batt] / 2);
  if (attr[A.volt] != null) s.spannung = attr[A.volt];
  if (attr[A.warn] != null) s.akku_warnung = attr[A.warn];      // 0 ok, 1 niedrig, 2 kritisch
  const j = JSON.stringify(s);
  if (j !== last) { client.publish(BASE + "/status", j, { retain: true, qos: 1 }); last = j; console.log("status", j); }
}
function takeNode(n) {
  if (!n || Number(n.node_id) !== NODE) return;
  for (const p of Object.values(A)) if (n.attributes && p in n.attributes) attr[p] = n.attributes[p];
  available = !!n.available; publish();
}
function onEvent(d) {                                            // DoorLock.LockOperation
  if (Number(d.node_id) !== NODE || d.cluster_id !== 257 || d.event_id !== 2) return;
  if (d.event_number != null && String(d.event_number) === lastEvent) return;   // doppelt gemeldet
  lastEvent = String(d.event_number);
  const ts = Number(d.timestamp), t = d.timestamp_type === 1 && ts > 1.6e12 && ts <= Date.now() + 60000 ? ts : Date.now();
  const zeit = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(t).replace(",", "");
  const e = d.data || {}, was = ["abgeschlossen", "aufgeschlossen", "betätigt", "betätigt", "Falle gezogen"][e.lockOperationType];
  const j = JSON.stringify({ aktion: e.lockOperationType, quelle: e.operationSource, zeit, text: zeit + " " + (was || "betätigt") });
  if (e.lockOperationType === undefined) return console.log("unbekanntes Ereignis, Felder:", Object.keys(e).join());
  client.publish(BASE + "/ereignis", j, { retain: true, qos: 1 }); console.log("ereignis", j, "Zeittyp", d.timestamp_type);
}
const CMD = { lock: "LockDoor", unlock: "UnboltDoor" };
let busy = false, lastCmd = "", lastCmdAt = 0;
function onCommand(topic, msg, packet) {
  const c = msg.toString();
  if (topic !== BASE + "/set" || c === "none") return;
  if (packet.retain) return console.log("Befehl verworfen: gespeichert (retained)");
  if (!Object.hasOwn(CMD, c)) return console.log("Befehl verworfen: unbekannt");
  const done = t => { console.log("Befehl", c + ":", t); client.publish(BASE + "/quittung", "0"); };   // Befehls-KO zuruecksetzen
  if (!available || !ws || ws.readyState !== 1) return done("verworfen, Schloss nicht erreichbar");
  if (busy || (c === lastCmd && Date.now() - lastCmdAt < 3000)) return done("verworfen, doppelt oder noch beschaeftigt");
  busy = true; lastCmd = c; lastCmdAt = Date.now();
  const id = "cmd" + lastCmdAt;
  const end = t => { if (!busy) return; busy = false; clearTimeout(to); pending.delete(id); done(t); };
  const to = setTimeout(() => end("keine Antwort nach 20 s"), 20000);
  pending.set(id, j => end(j.error_code !== undefined ? "FEHLER " + j.error_code + " " + String(j.details || "").slice(0, 150) : "ausgefuehrt"));
  ws.send(JSON.stringify({ message_id: id, command: "device_command", args: { node_id: NODE, endpoint_id: 1, cluster_id: 257, command_name: CMD[c], payload: {}, timed_request_timeout_ms: 5000 } }));
}
const pending = new Map();
function connect() {
  ws = new WebSocket(MATTER); let up = true;
  ws.on("open", () => { console.log("Matter-Server verbunden"); ws.send(JSON.stringify({ message_id: "start", command: "start_listening", args: {} })); });
  ws.on("pong", () => { up = true; });
  ws.on("message", m => {
    let j; try { j = JSON.parse(m); } catch { return; }
    if (pending.has(j.message_id)) return pending.get(j.message_id)(j);
    if (j.message_id === "start") {
      const n = (j.result || []).find(x => Number(x.node_id) === NODE);
      if (n) takeNode(n); else { console.log("Node", NODE, "nicht gefunden"); available = false; publish(); }
    } else if (j.event === "attribute_updated" && Number(j.data[0]) === NODE) { attr[j.data[1]] = j.data[2]; publish(); }
    else if (j.event === "node_updated" || j.event === "node_added") takeNode(j.data);
    else if (j.event === "node_removed" && Number(j.data) === NODE) { available = false; publish(); }
    else if (j.event === "node_event") onEvent(j.data);
  });
  ws.on("error", e => console.log("Matter-Fehler:", e.message));
  ws.on("close", () => { clearInterval(alive); available = false; publish(); setTimeout(connect, 5000); });
  alive = setInterval(() => { if (!up) return ws.terminate(); up = false; if (ws.readyState === 1) ws.ping(); }, 30000);
}
connect();
process.on("SIGTERM", () => { client.publish(BASE + "/erreichbar", "0", { retain: true, qos: 1 }, () => process.exit(0)); setTimeout(() => process.exit(0), 2000); });

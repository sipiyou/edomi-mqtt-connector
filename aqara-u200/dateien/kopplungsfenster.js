// Zweites Matter-System (z. B. Apple Home) am bereits gekoppelten Schloss zulassen.
// Liegt in /opt/matter-mqtt und nutzt das dort installierte Paket "ws".
//   node kopplungsfenster.js NODE-ID           zeigt nur die belegten Plaetze
//   node kopplungsfenster.js NODE-ID oeffnen   oeffnet das Fenster 15 Minuten und zeigt den Code
const WebSocket = require("ws");
const nodeId = Number(process.argv[2]);
const oeffnen = process.argv[3] === "oeffnen";
if (!Number.isInteger(nodeId) || nodeId < 1) {
  console.log("Aufruf: node kopplungsfenster.js NODE-ID [oeffnen]");
  process.exit(1);
}
const ws = new WebSocket("ws://127.0.0.1:5580/ws");
const ende = (code) => { ws.close(); process.exit(code); };
const sende = (id, command, args) => ws.send(JSON.stringify({ message_id: id, command, args }));
setTimeout(() => { console.log("Keine Antwort vom Matter-Server oder Schloss"); process.exit(1); }, 60000);

ws.on("open", () => sende("plaetze", "get_matter_fabrics", { node_id: nodeId }));
ws.on("error", (e) => { console.log("Matter-Server nicht erreichbar:", e.message); process.exit(1); });
ws.on("message", (daten) => {
  const m = JSON.parse(daten);
  if (m.message_id !== "plaetze" && m.message_id !== "fenster") return;
  if (m.error_code !== undefined) { console.log("Fehler", m.error_code, m.details || ""); return ende(1); }
  if (m.message_id === "plaetze") {
    const liste = m.result || [];
    console.log("Belegte Plaetze:", liste.length);
    for (const f of liste) console.log(" -", f.vendor_name || f.vendorName || "unbekannt", f.fabric_label || f.label || "");
    if (!oeffnen) return ende(0);
    return sende("fenster", "open_commissioning_window", { node_id: nodeId, timeout: 900 });
  }
  console.log("Code:", m.result.setup_manual_code, "(gilt", m.result.commissioning_timeout, "Sekunden)");
  ende(0);
});

# Aqara U200 in Edomi einbinden – ohne Aqara-Gateway

Das Türschloss Aqara U200 spricht Matter über Thread. Damit lässt es sich ohne Aqara-Hub und ohne Home Assistant in Edomi einbinden: Status anzeigen, abschließen und aufschließen.

```
U200 --Thread--> Border-Router --IPv6--> Matter-Server --> Brücke --MQTT--> Mosquitto --> MQTT-LBS --> Edomi
```

Der „Matter-Broker“ besteht aus zwei Teilen: dem **Matter-Server** (koppelt das Schloss und spricht mit ihm) und dem **MQTT-Broker** Mosquitto (gibt die Werte an Edomi weiter). Dazwischen übersetzt ein kleines Skript, die **Brücke** `matter-mqtt`.

**Download:** Anleitung und alle Dateien zusammen als [ZIP](https://github.com/sipiyou/edomi-mqtt-connector/raw/main/aqara-u200/aqara-u200-edomi.zip).

**Getestet mit:** U200 mit Firmware 3.0.0_0085, SLZB-MR4U (Core 3.4.8), matter-server 1.6.2, Node.js 24, Debian 13 im Proxmox-Container, Mosquitto 1.6.15. Andere Kombinationen sind nicht erprobt.

## Was du brauchst

| Teil | Hinweis |
|---|---|
| Aqara U200 mit Tastenfeld | In der Aqara-App eingerichtet, Firmware aktuell, Akku geladen |
| Matter-Code des Schlosses | 11 Ziffern, auf der Verpackung oder in der Anleitung. Nicht der Aqara-QR-Code. |
| Thread-Border-Router | Hier: SMLIGHT SLZB-MR4U. Du brauchst seine Thread-Zugangsdaten („Active Dataset“). |
| Linux-Rechner im selben Netz | Container oder VM, 1 GB RAM reicht. IPv6 muss im LAN funktionieren. |
| Laptop mit Linux und Bluetooth | Nur zum Anlernen, Python 3.12 oder neuer |
| Mosquitto | Läuft meist schon |
| MQTT-LBS 19002763 | Version 1.11 oder neuer. Ältere Versionen bleiben nach einem Broker-Neustart stehen. |

> **Sicherheit:** Das Schloss nimmt über Matter Befehle **ohne PIN** an. Wer auf deinem Broker senden darf, kann die Haustür öffnen. Mach deshalb Schritt 5, bevor du die Brücke startest.

## 1. Thread-Border-Router vorbereiten

1. Aktuelle stabile Firmware einspielen und ein Funkmodul als Thread-Border-Router (OTBR) betreiben.
2. Prüfen, ob das Thread-Netz eigene, zufällige Zugangsdaten hat. Bei unserem SLZB war noch ein öffentlich bekannter Standardschlüssel eingetragen. Neue Daten **vor** dem Anlernen vergeben, danach verlieren gekoppelte Geräte die Verbindung.
3. Das „Active Dataset“ kopieren (lange Zeichenfolge aus 0–9 und a–f). Es ist geheim wie ein WLAN-Passwort.
4. Die Weboberfläche des Border-Routers mit einem Passwort schützen.

## 2. Matter-Server installieren

Als root auf dem Linux-Rechner. Auf PCs `ARCH=x64`, auf dem Raspberry Pi `ARCH=arm64`. Node.js muss mindestens 22.13 sein.

```
apt update && apt install -y curl xz-utils
ARCH=arm64; V=v24.24.0
mkdir -p /opt/node /opt/matter-server
curl -fsSL https://nodejs.org/dist/$V/node-$V-linux-$ARCH.tar.xz | tar -xJ -C /opt/node --strip-components=1
export PATH=/opt/node/bin:$PATH
cd /opt/matter-server && npm init -y && npm install matter-server@1.6.2
useradd --system --home-dir /var/lib/matter --create-home matter
install -d -o matter -g matter -m 700 /var/lib/matter/data
```

`matter-server.service` nach `/etc/systemd/system/` kopieren. Heißt die Netzwerkkarte nicht `eth0`, den Namen dort anpassen. Dann:

```
systemctl daemon-reload && systemctl enable --now matter-server
journalctl -u matter-server -n 30
ip -6 route | grep "proto ra"
```

Die letzte Zeile muss eine Route **mit `via`** zeigen, das ist der Weg ins Thread-Netz. Fehlt sie, kommt das IPv6-Routing des Border-Routers nicht an. Dann zuerst das klären.

Die Oberfläche hat keinen Login und ist deshalb nur lokal erreichbar. Vom eigenen PC aus geht es per SSH-Tunnel, danach im Browser `http://localhost:5580` öffnen:

```
ssh -N -L 5580:127.0.0.1:5580 root@IP-DES-MATTER-SERVERS
```

## 3. Bluetooth zum Anlernen

Das Schloss wird zuerst per Bluetooth angesprochen. Der Server steht meist zu weit weg, deshalb dient ein Laptop neben der Tür als Bluetooth-Brücke. Er wird nur für diesen Schritt gebraucht.

1. Auf dem Server in `matter-server.service` am Ende der Zeile `ExecStart` ein ` --ble-proxy` anhängen, dann `systemctl daemon-reload && systemctl restart matter-server`.
2. Auf dem Laptop den SSH-Tunnel aus Schritt 2 starten und in einem zweiten Fenster:

```
python3 -m venv ~/matter-ble
~/matter-ble/bin/pip install matter-ble-proxy
~/matter-ble/bin/matter-ble-proxy --server ws://localhost:5580/ble
```

## 4. Schloss anlernen

**Tür offen lassen und den Schlüssel bereithalten.**

1. Auf dem Laptop `http://localhost:5580` öffnen und das Thread-Dataset hinterlegen („Add Or Update Thread Network“).
2. Die Set-Taste am Schloss **kurz** antippen. 3 Sekunden halten startet dagegen die Motorkalibrierung.
3. In der Oberfläche ein neues Gerät hinzufügen und den 11-stelligen Matter-Code eingeben.
4. Die **Node-ID** des Schlosses notieren, sie wird in Schritt 6 gebraucht.

**Das Schloss piept zweimal und blinkt rot?** So war es bei uns. Geholfen hat, nur Matter zurückzusetzen:

1. Am Tastenfeld die Bestätigen-Taste 3 Sekunden halten, bis die Ansage kommt.
2. Mit Admin-Code oder Fingerabdruck bestätigen.
3. Die **4** drücken, aber nur, wenn die Ansage dafür „Matter zurücksetzen“ nennt.
4. Die Set-Taste kurz antippen und das Anlernen wiederholen.

Bei uns funktionierten Fingerabdruck und Aqara-App danach weiter. **Nicht** Verriegeln- und Bestätigen-Taste zusammen 5 Sekunden halten: Das leitet den kompletten Werksreset ein.

Nach dem Anlernen `--ble-proxy` wieder entfernen und den Matter-Server neu starten. Der Laptop wird nicht mehr gebraucht.

## 5. MQTT-Broker absichern

**Achtung:** Danach gelten die Rechte für alle Geräte am Broker. Vorher notieren, welche Topics die anderen Geräte nutzen, und `/etc/mosquitto` sichern.

```
mosquitto_passwd -c /etc/mosquitto/passwd edomi
mosquitto_passwd /etc/mosquitto/passwd matter
```

`-c` nur beim ersten Benutzer, es legt die Datei neu an. Gibt es schon eine Passwortdatei, `-c` weglassen.

`mosquitto-acl.txt` als `/etc/mosquitto/acl` ablegen und oben die Topics der anderen Geräte ergänzen. In die Mosquitto-Konfiguration:

```
allow_anonymous true
password_file /etc/mosquitto/passwd
acl_file /etc/mosquitto/acl
```

Mit `allow_anonymous true` laufen Geräte ohne Login weiter, aber nur auf den freigegebenen Topics. `matter/tuerschloss/set` darf dort **nie** stehen, auch nicht über `#` oder `matter/#`.

Mosquitto neu starten und prüfen, ob alle Geräte wieder da sind. Im MQTT-LBS an **E4** den Benutzer `edomi` und an **E5** das Passwort eintragen.

## 6. Brücke installieren

```
export PATH=/opt/node/bin:$PATH
mkdir -p /opt/matter-mqtt && cd /opt/matter-mqtt
npm init -y && npm install mqtt@5.18.1 ws@8.23.4
```

Dateien kopieren:

- `matter-mqtt.js` nach `/opt/matter-mqtt/`
- `matter-mqtt.service` nach `/etc/systemd/system/`
- `matter-mqtt.env` nach `/etc/`, darin Broker-Adresse, Passwort und Node-ID eintragen (optional `ZEITZONE`, Standard `Europe/Berlin`)

```
chown root:root /etc/matter-mqtt.env && chmod 600 /etc/matter-mqtt.env
systemctl daemon-reload && systemctl enable --now matter-mqtt
journalctl -u matter-mqtt -f
```

Im Protokoll sollten „MQTT verbunden“, „erreichbar 1“ und eine Zeile mit `status` stehen. Schließt du mit der Aqara-App, ändert sich der Status.

| Topic | Inhalt |
|---|---|
| `matter/tuerschloss/status` | JSON: zustand, verriegelt, akku, spannung, akku_warnung |
| `matter/tuerschloss/erreichbar` | 1 oder 0 |
| `matter/tuerschloss/ereignis` | JSON: aktion, quelle, zeit, text (z. B. „01.01. 19:36 aufgeschlossen“) |
| `matter/tuerschloss/set` | Befehl: `lock` oder `unlock` |
| `matter/tuerschloss/quittung` | 0 nach jedem Befehl, setzt das Befehls-KO zurück |

`unlock` schließt auf, zieht aber nicht die Falle.

## 7. Edomi einrichten

1. Interne KOs anlegen: verriegelt, Zustand, erreichbar, Akku, Akku-Warnung, letzter Auslöser (Text), letzte Betätigung (Text), Befehl.
2. In der Admin-Seite des MQTT-LBS `AqaraU200_Matter.json` importieren und die KOs zuordnen. Beim „Schließbefehl“ dasselbe KO bei **RD und WR** eintragen.
3. Projekt aktivieren.

| KO | Werte |
|---|---|
| Zustand | 0 = nicht ganz verriegelt, 1 = verriegelt, 2 = aufgeschlossen, 3 = Falle gezogen |
| Akku-Warnung | 0 = ok, 1 = niedrig, 2 = kritisch |
| Befehl | 1 = abschließen, 2 = aufschließen, springt danach auf 0 |

**Für das Befehls-KO gilt:** nicht remanent, nicht für den Fernzugriff freigeben und in der Visu hinter eine PIN legen, am besten mit Rückfrage vor dem Aufschließen.

**Erster Test:** bei offener Tür auf- und abschließen, den Schlüssel in der Tasche.

## 8. Optional: Apple Home Key (Öffnen mit dem iPhone)

Das Schloss kann zusätzlich in Apple Home eingebunden werden, Edomi bleibt dabei gekoppelt. Danach öffnet das iPhone die Tür am Tastenfeld mit der Karte „Zuhause“ aus der Wallet. Bei uns ging das mit iOS 27 und dem SLZB-MR4U als Border-Router **ohne HomePod und ohne Apple TV**. Andere Quellen nennen eine Apple-Zentrale als Voraussetzung, eine Garantie ist das also nicht.

**Vorher wissen:**

- Die Karte und die Home-App schließen die Haustür auf, **auch bei scharfer Alarmanlage** und an der PIN in der Visu vorbei. Mit Expressmodus genügt das Dranhalten, ohne Face ID. Zum Testen die Alarmanlage unscharf schalten.
- Das Schloss hat 5 Plätze. Edomi belegt einen, **jedes Apple-Zuhause belegt zwei**.

**Koppeln:**

1. `kopplungsfenster.js` nach `/opt/matter-mqtt/` kopieren und auf dem Matter-Server ausführen (`5` durch deine Node-ID ersetzen). Ohne `oeffnen` zeigt das Skript nur die belegten Plätze.

```
/opt/node/bin/node /opt/matter-mqtt/kopplungsfenster.js 5 oeffnen
```

2. Am iPhone (im selben WLAN, Bluetooth an, nah am Schloss) in der Home-App **+ → Gerät hinzufügen → Weitere Optionen** wählen und den angezeigten Code eingeben. Er gilt 15 Minuten. Nicht den Code von der Verpackung nehmen.
3. Den Home-Schlüssel einrichten und in der Wallet nach der Karte „Zuhause“ schauen.
4. Bei offener Tür testen: iPhone-Oberkante ans **Tastenfeld** halten, nicht ans Schloss. Reagiert nichts, das Tastenfeld vorher durch Berühren aufwecken.

Bleibt die Home-App bei „Bitte warten“ stehen: abbrechen, App ganz schließen und mit demselben Code erneut versuchen, solange er gilt.

**Mehrere iPhones:**

| Weg | Ergebnis |
|---|---|
| Personen ins Zuhause einladen | Braucht laut [Apple](https://support.apple.com/102386) eine Steuerzentrale (HomePod, Apple TV). Ohne sie bot die Home-App bei uns nur „Gast“ mit Zahlencode an, und das endete mit einem Fehler. |
| Zweites iPhone mit eigenem Zuhause und neuem Code | Das Koppeln hat bei uns ohne Zentrale geklappt. Danach sind alle 5 Plätze belegt. Ob beide Karten nebeneinander öffnen, ist noch nicht getestet. |

Ab drei iPhones bleibt also nur die Einladung mit Steuerzentrale. Diesen Weg haben wir nicht erprobt.

**Matter nicht am Tastenfeld zurücksetzen** (Menüpunkt 4), auch wenn das bei Home-Key-Problemen oft empfohlen wird: Das löscht auch die Kopplung mit Edomi.

## Gut zu wissen

- **Wer oder womit geöffnet wurde, meldet das Schloss nicht.** Im Test mit Firmware 3.0.0_0085 kamen Hand, Keypad, PIN und Fingerabdruck alle mit „Quelle unbekannt“ und ohne Benutzer an. Nur Befehle über Matter (also aus Edomi) sind erkennbar.
- **Das Schloss weiß nicht, ob die Tür zu ist.** „Verriegelt“ heißt nur, dass der Riegel draußen ist. Dafür braucht es einen Kontakt an der Tür. Sitzt ein Reedkontakt im Schließblech, gilt: Schloss meldet „verriegelt“, der Kontakt aber nicht = Tür ist offen. Beide melden einige Sekunden versetzt, eine Warnung also erst nach etwa 5 Sekunden anzeigen.
- **`/var/lib/matter/data` sichern.** Ohne diese Daten muss das Schloss neu angelernt werden.
- **Aussetzer:** Dann ist meist der Funk zu schwach. Ein Thread-Gerät mit Netzstecker zwischen Border-Router und Schloss kann helfen.
- **Apple Home Key** funktioniert zusätzlich, siehe Schritt 8.

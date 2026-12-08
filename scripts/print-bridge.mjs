/**
 * Local ESC/POS print bridge for Wi‑Fi / LAN thermal printers.
 * Browsers cannot open TCP :9100 — this tiny server can.
 *
 * Usage (on the counter PC, same LAN as the printer):
 *   npm run print:bridge
 *
 * Then in POS set print mode to "Wi‑Fi / Network" and printer IP (e.g. 192.168.1.50).
 * Optional: PRINT_BRIDGE_PORT=39100 PRINTER_HOST=192.168.1.50 PRINTER_PORT=9100
 */
import http from "node:http";
import net from "node:net";

const LISTEN = Number(process.env.PRINT_BRIDGE_PORT || 39100);
const DEFAULT_HOST = process.env.PRINTER_HOST || "";
const DEFAULT_PORT = Number(process.env.PRINTER_PORT || 9100);

function sendTcp(host, port, buffer) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port }, () => {
      socket.write(buffer, (err) => {
        if (err) reject(err);
        else {
          socket.end();
          resolve();
        }
      });
    });
    socket.setTimeout(8000);
    socket.on("timeout", () => {
      socket.destroy();
      reject(new Error("Printer TCP timeout"));
    });
    socket.on("error", reject);
  });
}

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS, GET");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

const server = http.createServer(async (req, res) => {
  cors(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === "GET" && (req.url === "/" || req.url === "/health")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "uae-pos-print-bridge", listen: LISTEN }));
    return;
  }
  if (req.method !== "POST" || req.url !== "/print") {
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  const chunks = [];
  for await (const c of req) chunks.push(c);
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    res.writeHead(400);
    res.end("Invalid JSON");
    return;
  }

  const host = String(body.host || DEFAULT_HOST || "").trim();
  const port = Number(body.port || DEFAULT_PORT);
  if (!host) {
    res.writeHead(400);
    res.end("Missing printer host");
    return;
  }

  let buffer;
  if (body.dataBase64) {
    buffer = Buffer.from(String(body.dataBase64), "base64");
  } else if (typeof body.text === "string") {
    buffer = Buffer.from(body.text, "utf8");
  } else {
    res.writeHead(400);
    res.end("Missing text/dataBase64");
    return;
  }

  try {
    await sendTcp(host, port, buffer);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, host, port, bytes: buffer.length }));
    console.log(`Printed ${buffer.length} bytes → ${host}:${port}`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`Print failed → ${host}:${port}`, msg);
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: msg }));
  }
});

server.listen(LISTEN, "127.0.0.1", () => {
  console.log(`UAE POS print bridge on http://127.0.0.1:${LISTEN}/print`);
  console.log(`Default printer ${DEFAULT_HOST || "(set per request)"}:${DEFAULT_PORT}`);
});

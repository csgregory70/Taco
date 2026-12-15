import { createServer } from "node:http";
import { readFileSync, mkdirSync, writeFileSync, unlink } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { openWorkspace } from "./database.mjs";

const port = Number(process.env.TACO_PORT || 48735);
const host = "127.0.0.1:" + port;
const origin = "http://" + host;
const folder = process.env.TACO_DATA_DIR || import.meta.dirname;
const files = new Map(Object.entries({"/":"text/html","/index.html":"text/html","/styles.css":"text/css",
  "/COM_Workflow.svg":"image/svg+xml","/COM_Relationships.svg":"image/svg+xml",
  "/model.js":"text/javascript","/workspace.js":"text/javascript","/app.js":"text/javascript","/psc-logo.jpg":"image/jpeg"}));
const token = randomBytes(32).toString("hex");
let workspace;
const reject = (status, message) => { throw Object.assign(new Error(message), {status}); };
async function input(req) {
  const chunks = [];
  let bytes = 0;
  for await (const part of req) {
    bytes += part.length;
    if (bytes > 64 * 1024 * 1024) reject(413,"Workspace exceeds the local request size limit.");
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const server = createServer(async (req,res) => {
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Content-Security-Policy","default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("Content-Type","application/json; charset=utf-8");
  try {
    if (req.headers.host !== host) reject(403,"Invalid host.");
    if (req.method === "GET" && files.has(req.url)) {
      res.setHeader("Content-Type",files.get(req.url));
      const content = readFileSync(new URL(req.url === "/" ? "index.html" : req.url.slice(1),import.meta.url));
      return res.end(files.get(req.url) === "text/html" ? content.toString().replace('<html lang="en">','<html lang="en" data-sqlite>') : content);
    }
    if (req.method === "POST" && req.url === "/import" && req.headers.origin === "null") {
      const form = new URLSearchParams(await input(req));
      if (form.get("token") !== token) reject(403,"Restart the launcher to import.");
      if (workspace.generation()) reject(409,"The SQLite workspace already has data. No records were replaced.");
      const state = JSON.parse(form.get("workspace"));
      try { workspace.save(state,0); }
      catch (error) {
        if (error.message.startsWith("Conflicting ")) reject(409,error.message);
        throw error;
      }
      res.writeHead(303,{Location:"/"});
      return res.end();
    }
    if (req.headers["x-taco"] !== "workspace" || (req.headers.origin && req.headers.origin !== origin)) reject(403,"Local access only.");
    if (req.method === "GET" && req.url === "/api/start") return res.end(JSON.stringify({start: startupToken()}));
    if (req.url !== "/api/workspace") reject(404,"Not found.");
    if (req.method === "GET") return res.end(JSON.stringify(workspace.load()));
    if (req.method !== "PUT" || req.headers.origin !== origin || req.headers["content-type"] !== "application/json") reject(403,"Local access only.");
    const {state,generation} = JSON.parse(await input(req));
    if (!Number.isSafeInteger(generation) || !state?.setup || !state.draft ||
        !["records","rfis","tasks"].every(key=>Array.isArray(state[key]))) reject(400,"Invalid workspace.");
    res.end(JSON.stringify(workspace.save(state,generation)));
  } catch(error) {
    if (!error.status) console.error(error.message);
    res.statusCode = error.status || 500;
    res.end(JSON.stringify({error: error.status ? error.message : "The database could not save or load the workspace."}));
  }
});

function startupToken() {
  return workspace.generation() ? null : token;
}
function fileLaunchURL(target) {
  // Windows can strip a fragment when opening a local file. Let the browser
  // navigate to the exact index.html URL so it also sees that file's storage.
  const path = join(tmpdir(), "Taco-" + randomBytes(16).toString("hex") + ".html");
  writeFileSync(path, '<!doctype html><meta charset="utf-8"><title>Opening Taco</title>' +
    '<script>location.replace(' + JSON.stringify(target.href) + ')</script>', {flag:"wx"});
  setTimeout(() => unlink(path, () => {}), 10000);
  return pathToFileURL(path).href;
}
function launch(url) {
  spawn("rundll32.exe",["url.dll,FileProtocolHandler",url],{windowsHide:true,stdio:"ignore"}).unref();
}
function clearData(local) {
  // Only the local command can reset SQLite, including when Taco is already running.
  const db = workspace || openWorkspace(join(folder,"workspace.sqlite"));
  try {
    db.save({setup:{},draft:{},records:[],tasks:[],rfis:[]},db.generation(),true);
  } finally {
    if (!workspace) db.close();
  }

  // A saved link must never be able to erase a later browser session.
  const key = randomBytes(32).toString("hex");
  const once = createServer((req,res) => {
    if (req.method !== "GET" || req.headers.origin !== "null" ||
        req.headers.host !== "127.0.0.1:" + once.address()?.port || req.url !== "/" + key) {
      res.writeHead(403).end();
      return;
    }
    once.close();
    res.writeHead(200,{"Access-Control-Allow-Origin":"null","Cache-Control":"no-store",Connection:"close"}).end(origin);
  });
  once.listen(0,"127.0.0.1",()=>{
    local.hash = "clear-browser=" + once.address().port + "-" + key;
    launch(fileLaunchURL(local));
    setTimeout(()=>once.close(),60000).unref();
  });
}
function openBrowser(start) {
  if (start !== null && !/^[a-f0-9]{64}$/.test(start)) throw new Error("Invalid local server.");
  const local = new URL("index.html",import.meta.url);
  if (process.argv.includes("--clear")) return clearData(local);
  if (!start) return launch(origin);
  local.hash = "start-sqlite=" + start + "-" + port;
  launch(fileLaunchURL(local));
}
server.on("error",async error => {
  if (error.code === "EADDRINUSE" && process.argv.includes("--open")) {
    const check = await fetch(origin + "/api/start",{headers:{"X-Taco":"workspace"},redirect:"error"});
    if (check.ok) return openBrowser((await check.json()).start);
  }
  throw error;
});
server.listen(port,"127.0.0.1",()=>{
  mkdirSync(folder,{recursive:true});
  workspace = openWorkspace(join(folder,"workspace.sqlite"));
  console.log("Taco SQLite is running at " + origin + ". Press Ctrl+C to stop.");
  if (process.argv.includes("--open")) openBrowser(startupToken());
});
process.on("SIGINT",()=>server.close(()=>workspace?.close()));

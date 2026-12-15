"use strict";

const workspace = (() => {
  const sql = document.documentElement.hasAttribute("data-sqlite");
  const tabs = sql ? new BroadcastChannel("taco-workspace") : null;
  const status = document.querySelector(".workspace-status");
  const headers = { "X-Taco": "workspace", "Content-Type": "application/json" };
  let version = 0, projection = new Map(), dirty = false, saving = false, failed = false;
  let savedMessage = "", retryTimer;

  function accept(result) {
    version = result.generation;
    projection = new Map(result.log.map(row => [row.orderID, row]));
    status.textContent = "SQLite · Saved";
  }

  async function load() {
    if (!sql) {
      const clear = location.protocol === "file:" && location.hash.match(/^#clear-browser=(\d{1,5})-([a-f0-9]{64})$/);
      if (clear) {
        const response = await fetch("http://127.0.0.1:" + clear[1] + "/" + clear[2]);
        const origin = await response.text();
        if (!response.ok || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)) throw new Error("Clear request expired.");
        localStorage.removeItem(storageKey);
        location.replace(origin + "/#cleared");
        return null;
      }
      const data = localStorage.getItem(storageKey);
      const startup = location.hash.match(/^#start-sqlite=([a-f0-9]{64})(?:-(\d{1,5}))?$/);
      if (location.protocol === "file:" && startup) {
        const url = "http://127.0.0.1:" + (startup[2] || "48735") + "/";
        if (data && confirm("Copy this browser’s revision workspace into the empty local SQLite database? The browser copy will remain unchanged.")) {
          const form = document.createElement("form");
          form.method = "post";
          form.action = url + "import";
          for (const [name, value] of Object.entries({ token: startup[1], workspace: data })) {
            const input = document.createElement("input");
            input.type = "hidden";
            input.name = name;
            input.value = value;
            form.append(input);
          }
          document.body.append(form);
          form.submit();
        } else location.replace(url);
        return null;
      }
      if (!data) return fresh();
      // Legacy browser records can be edited individually to resolve import conflicts.
      const local = JSON.parse(data);
      if (!local.customerOrders) {
        try { return TacoModel.normalize(local); }
        catch (error) {
          if (!error.message.startsWith("Conflicting ")) throw error;
          notify(error.message, true);
          return JSON.parse(data);
        }
      }
      return local;
    }
    status.textContent = "Opening SQLite…";
    const response = await fetch("/api/workspace", {headers});
    if (!response.ok) throw new Error("Unable to load the SQLite workspace.");
    const result = await response.json();
    accept(result);
    if (location.hash === "#cleared") {
      history.replaceState(null,"",location.pathname);
      tabs.postMessage(version);
      notify("Taco data cleared.");
    }
    return result.state || fresh();
  }

  async function send(data) {
    const response = await fetch("/api/workspace", {
      method: "PUT", headers, body: JSON.stringify({state:data,generation:version})
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || "Save failed."), {status:response.status});
    accept(result);
  }

  async function flush() {
    if (saving || failed) return;
    clearTimeout(retryTimer);
    saving = true;
    try {
      while (dirty) {
        dirty = false;
        await send(state);
      }
      if (savedMessage) notify(savedMessage);
      savedMessage = "";
    } catch (error) {
      dirty = true;
      failed = Boolean(error.status);
      status.textContent = failed ? "Not saved · " + error.message : "Not saved · Reconnecting to SQLite";
      notify(status.textContent, true);
      if (!failed) retryTimer = setTimeout(flush, 4000);
    } finally {
      saving = false;
    }
  }

  function save(message) {
    if (!sql) {
      localStorage.setItem(storageKey, JSON.stringify(state));
      if (message) notify(message);
      return true;
    }
    if (failed) {
      notify(status.textContent,true);
      return false;
    }
    dirty = true;
    status.textContent = "SQLite · Saving…";
    if (message) savedMessage = message;
    clearTimeout(retryTimer);
    if (message) flush();
    else retryTimer = setTimeout(flush, 150);
    return true;
  }

  tabs?.addEventListener("message", event => {
    if (event.data > version && !dirty && !saving) location.reload();
  });
  window.addEventListener("storage", event => {
    if (!sql && event.key === storageKey && event.newValue === null) location.reload();
  });

  window.addEventListener("beforeunload", event => {
    if (!dirty && !saving) return;
    event.preventDefault();
    event.returnValue = true;
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden && dirty) flush(); });
  return {load,save,sql,logRow:id=>dirty || saving ? undefined : projection.get(id)};
})();

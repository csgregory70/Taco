import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import model from "./model.js";

const json = JSON.stringify;
const parse = JSON.parse;
const groups = {
  direct: "EstimateLabor", indirect: "EstimateLabor", owned: "EstimateEquipment",
  motor: "EstimateEquipment", other: "EstimateEquipment", materials: "EstimateMaterials", vendors: "EstimateSubcontracts"
};
const lineTables = [...new Set(Object.values(groups))];
const approvalFields = ["advanceDate", "controlsApproval", "controlsDate", "pmApproved", "internalDate",
  "commercialsSignatureDate", "customerDate", "pmPackage", "pmRelease", "budgetConfirmed", "scheduleConfirmed"];
const documents = ["contract", "org", "pesOrg", "notice", "customerForm", "files", "estimateFiles", "approvalFiles", "commercialsSignature"];
const generated = (keys, type = "TEXT") => keys.map(k =>
  k + " " + type + " GENERATED ALWAYS AS (nullif(json_extract(data, '$." + k + "'), '')) VIRTUAL").join(", ");
const revisionFK = "FOREIGN KEY(orderID,version) REFERENCES CORevision(orderID,version) ON DELETE CASCADE";
const schema = `
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=3000;
CREATE TABLE IF NOT EXISTS Project(
  projectID INTEGER PRIMARY KEY CHECK(projectID=1), generation INTEGER NOT NULL,
  data TEXT NOT NULL, draft TEXT NOT NULL, ${generated(["job","customer","contractNumber","originalContractValue","company","projectTitle"])}
);
CREATE TABLE IF NOT EXISTS CustomerCO(
  projectID INTEGER REFERENCES Project, customerKey TEXT PRIMARY KEY, customerNumber TEXT NOT NULL,
  data TEXT NOT NULL, ${generated(model.sharedFields)}, UNIQUE(projectID,customerNumber COLLATE NOCASE)
);
CREATE TABLE IF NOT EXISTS ChangeOrder(
  orderID INTEGER PRIMARY KEY, projectID INTEGER NOT NULL REFERENCES Project, position INTEGER NOT NULL,
  co INTEGER UNIQUE, customerKey TEXT REFERENCES CustomerCO, currentVersion INTEGER NOT NULL, logVersion INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS CORevision(
  orderID INTEGER REFERENCES ChangeOrder ON DELETE CASCADE, version INTEGER, data TEXT NOT NULL,
  ${generated(["pcoRevision","coRevision","title","scope","estimateScope","status","basis","pcoCategory","pcoSubcategory","identified","source"])},
  ${generated(["customerValue","cost","days","actual"],"REAL")}, estimate REAL,
  pricingKeys TEXT, PRIMARY KEY(orderID,version)
);
${lineTables.map(table => `CREATE TABLE IF NOT EXISTS ${table}(
  orderID INTEGER, version INTEGER, category TEXT NOT NULL, position INTEGER, data TEXT NOT NULL,
  ${generated(["name","type","tax"])}, ${generated(table === "EstimateMaterials" ? ["qty","rate"] :
    table === "EstimateSubcontracts" ? ["price"] : ["st","stRate","ot","otRate","diem"], "REAL")},
  amount REAL NOT NULL, PRIMARY KEY(orderID,version,category,position), ${revisionFK}
);`).join("\n")}
CREATE TABLE IF NOT EXISTS ScheduleImpact(
  orderID INTEGER, version INTEGER, position INTEGER, data TEXT NOT NULL,
  ${generated(["name","activity"])}, ${generated(["extension","project"],"INTEGER")},
  PRIMARY KEY(orderID,version,position), ${revisionFK}
);
CREATE TABLE IF NOT EXISTS Budget(
  orderID INTEGER, version INTEGER, position INTEGER, data TEXT NOT NULL,
  ${generated(["code","scope"])}, ${generated(["requested","established","allocation","actual","progress"],"REAL")},
  PRIMARY KEY(orderID,version,position), ${revisionFK}
);
CREATE TABLE IF NOT EXISTS Approval(
  orderID INTEGER, version INTEGER, kind TEXT, approvalDate TEXT, data TEXT NOT NULL,
  PRIMARY KEY(orderID,version,kind), ${revisionFK}
);
CREATE TABLE IF NOT EXISTS Document(
  projectID INTEGER NOT NULL REFERENCES Project, orderID INTEGER, version INTEGER,
  owner TEXT NOT NULL, category TEXT NOT NULL, position INTEGER, name TEXT, metadata TEXT NOT NULL,
  content BLOB NOT NULL, ${revisionFK}
);
CREATE TABLE IF NOT EXISTS Task(
  id TEXT PRIMARY KEY, orderID INTEGER NOT NULL REFERENCES ChangeOrder ON DELETE CASCADE, position INTEGER,
  data TEXT NOT NULL, ${generated(["label","owner","createdDate","createdAt","due","sentDate"])}, ${generated(["done","notRequired","superseded"],"INTEGER")}
);
CREATE TABLE IF NOT EXISTS ActivityHistory(
  orderID INTEGER REFERENCES ChangeOrder ON DELETE CASCADE, position INTEGER, data TEXT NOT NULL,
  ${generated(["date","time","number","revision","sheet","text","actor"])}, PRIMARY KEY(orderID,position)
);
CREATE TABLE IF NOT EXISTS RFI(
  projectID INTEGER REFERENCES Project, position INTEGER, data TEXT NOT NULL,
  ${generated(["number","subject","submitted","status","createdAt"])}, PRIMARY KEY(projectID,position)
);
`;
const logView = `CREATE VIEW IF NOT EXISTS vw_COLog AS
WITH labor AS (
  SELECT orderID,version,
    sum(coalesce(st,0)+coalesce(ot,0)) FILTER(WHERE category='direct' AND (st IS NOT NULL OR ot IS NOT NULL)) AS directHours,
    sum(amount) FILTER(WHERE category='direct') AS directLabor,
    sum(coalesce(st,0)+coalesce(ot,0)) FILTER(WHERE category='indirect' AND (st IS NOT NULL OR ot IS NOT NULL)) AS indirectHours,
    sum(amount) FILTER(WHERE category='indirect') AS indirectLabor
  FROM EstimateLabor GROUP BY orderID,version
), equipment AS (
  SELECT orderID,version,sum(amount) AS equipment FROM EstimateEquipment GROUP BY orderID,version
), materials AS (
  SELECT orderID,version,sum(amount) FILTER(WHERE type IS NOT 'Indirect') AS directMaterials,
    sum(amount) FILTER(WHERE type='Indirect') AS indirectMaterials FROM EstimateMaterials GROUP BY orderID,version
), vendors AS (
  SELECT orderID,version,sum(amount) FILTER(WHERE type='Fabricator') AS fabrication,
    sum(amount) FILTER(WHERE type='Subcontract') AS subcontracts FROM EstimateSubcontracts GROUP BY orderID,version
), budgets AS (
  SELECT orderID,version,group_concat(code,', ' ORDER BY position) AS phaseCodes,sum(established) AS establishedBudget
  FROM Budget GROUP BY orderID,version
)
SELECT o.orderID,o.projectID,o.position,o.co,c.customerNumber,o.logVersion,o.currentVersion,
  json_extract(live.data,'$.createdAt') AS createdAt,
  coalesce(r.coRevision,r.pcoRevision) AS revision, r.title,coalesce(r.estimateScope,r.scope) AS scope,
  r.basis,r.pcoCategory,r.pcoSubcategory,live.status AS internalStatus,b.phaseCodes,b.establishedBudget,r.estimate,
  coalesce(r.customerValue,r.estimate,r.cost) AS revenue,r.actual,
  round(l.directHours,2) AS directHours, round(l.directLabor,2) AS directLabor,
  round(l.indirectHours,2) AS indirectHours,round(l.indirectLabor,2) AS indirectLabor,
  round(e.equipment,2) AS equipment,round(m.directMaterials,2) AS directMaterials,
  round(m.indirectMaterials,2) AS indirectMaterials,round(s.fabrication,2) AS fabrication,
  round(s.subcontracts,2) AS subcontracts,
  coalesce(json_extract(live.data,'$.clientLog.delayDays'),r.days) AS delayDays,
  json_extract(live.data,'$.clientLog.success') AS success, json_extract(live.data,'$.clientLog.startDate') AS startDate,
  coalesce(json_extract(live.data,'$.clientLog.completionDate'),json_extract(live.data,'$.completed')) AS completionDate,
  json_extract(live.data,'$.clientLog.approvedValue') AS approvedValue, json_extract(live.data,'$.clientLog.awaitingAmendment') AS awaitingAmendment,
  ${model.sharedFields.map(key => "coalesce(c." + key + ",nullif(json_extract(live.data,'$.clientLog." + key + "'),'')) AS " + key).join(",\n  ")}
FROM ChangeOrder o JOIN CORevision r ON r.orderID=o.orderID AND r.version=o.logVersion
JOIN CORevision live ON live.orderID=o.orderID AND live.version=o.currentVersion
LEFT JOIN CustomerCO c ON c.customerKey=o.customerKey
LEFT JOIN labor l ON l.orderID=r.orderID AND l.version=r.version
LEFT JOIN equipment e ON e.orderID=r.orderID AND e.version=r.version
LEFT JOIN materials m ON m.orderID=r.orderID AND m.version=r.version
LEFT JOIN vendors s ON s.orderID=r.orderID AND s.version=r.version
LEFT JOIN budgets b ON b.orderID=r.orderID AND b.version=r.version;
`;

export function openWorkspace(filename) {
  const db = new DatabaseSync(filename);
  db.exec(schema);
  for (const table of ["Task", "RFI"]) {
    if (!db.prepare("PRAGMA table_xinfo(" + table + ")").all().some(column => column.name === "createdAt"))
      db.exec("ALTER TABLE " + table + " ADD COLUMN " + generated(["createdAt"]));
  }
  if (!db.prepare("PRAGMA table_xinfo(CORevision)").all().some(column => column.name === "pcoSubcategory")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("ALTER TABLE CORevision ADD COLUMN " + generated(["pcoSubcategory"]));
      const upgrade = db.prepare(`UPDATE CORevision SET data = json_set(data, '$.pcoCategory', ?, '$.pcoSubcategory', ?)
        WHERE pcoCategory = ? AND pcoSubcategory IS NULL`);
      for (const [old, pair] of model.legacyCategories) upgrade.run(...pair, old);
      db.exec("DROP VIEW IF EXISTS vw_COLog");
      db.exec(logView);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } else db.exec(logView);
  // Expose the same setup fields on workspaces created before the project header was editable.
  const projectColumns = db.prepare("PRAGMA table_xinfo(Project)").all();
  for (const key of ["company", "projectTitle"]) {
    if (!projectColumns.some(column => column.name === key))
      db.exec("ALTER TABLE Project ADD COLUMN " + generated([key]));
  }
  const statements = new Map();
  function query(sql) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  }
  const rows = sql => query(sql).all();
  const log = () => rows("SELECT * FROM vw_COLog ORDER BY position");
  const generation = () => query("SELECT generation FROM Project").get()?.generation ?? 0;
  const fingerprint = value => createHash("sha256").update(json(value)).digest("hex");
  let previous = new Map();
  let cachedGeneration;
  const insert = (table, ...values) => query("INSERT INTO " + table + " VALUES (" + values.map(() => "?").join(",") + ")").run(...values);

  function extractFiles(data, owner, id = null, version = null) {
    for (const category of documents) {
      if (!Array.isArray(data[category])) continue;
      data[category].forEach(({ data: content, ...meta }, i) => {
        insert("Document", 1, id, version, owner, category, i, meta.name, json(meta), Buffer.from(content, "base64"));
      });
      data[category] = [];
    }
  }

  function saveRevision(record, version, setup, current) {
    const {id, pricing, history, revisions, co, ...data} = record;
    if (current) delete data.customerNumber;
    const schedule = data.schedule?.rows;
    if (schedule) data.schedule = { ...data.schedule, rows: [] };
    const budget = data.budget;
    if (budget) data.budget = [];
    const approvals = [];
    for (const key of approvalFields) {
      if (data[key] === undefined) continue;
      const val = data[key];
      approvals.push([key, typeof val === "string" ? val : val?.date ?? null, json(val)]);
      delete data[key];
    }
    const estimate = data.estimatedBudget?.reduce((sum, row) => sum + Number(row.requested), 0);
    const fields = { ...data };
    for (const key of documents) if (Array.isArray(fields[key])) fields[key] = [];
    insert("CORevision", id, version, json(fields), estimate == null ? null : Math.round(estimate * 100) / 100,
      pricing ? json(Object.keys(pricing)) : null);
    extractFiles(data, "revision", id, version);
    for (const [group, entries] of Object.entries(pricing || {})) {
      if (!Object.hasOwn(groups, group)) throw new Error("Unsupported estimate category");
      entries.forEach((row, i) => insert(groups[group], id, version, group, i, json(row),
        model.lineCost(group, row, record.approvedRates || setup)));
    }
    schedule?.forEach((row, i) => insert("ScheduleImpact", id, version, i, json(row)));
    budget?.forEach((row, i) => insert("Budget", id, version, i, json(row)));
    approvals.forEach(parts => insert("Approval", id, version, ...parts));
  }

  function load() {
    const project = query("SELECT * FROM Project").get();
    if (!project) return { generation: 0, state: null, log: [] };
    const state = { setup: parse(project.data),draft: parse(project.draft),records:[],customerOrders:{},tasks:[],rfis:[] };
    for (const row of rows("SELECT * FROM CustomerCO")) state.customerOrders[row.customerKey] = parse(row.data);
    const versions = new Map();
    for (const row of rows("SELECT * FROM CORevision ORDER BY version")) {
      const item = parse(row.data);
      if (row.pricingKeys) item.pricing = Object.fromEntries(parse(row.pricingKeys).map(key => [key,[]]));
      if (!versions.has(row.orderID)) versions.set(row.orderID, []);
      versions.get(row.orderID).push(item);
    }
    const revision = row => versions.get(row.orderID)[row.version];
    for (const table of lineTables) {
      for (const row of rows("SELECT * FROM " + table + " ORDER BY position")) revision(row).pricing[row.category].push(parse(row.data));
    }
    for (const row of rows("SELECT * FROM ScheduleImpact ORDER BY position")) revision(row).schedule.rows.push(parse(row.data));
    for (const row of rows("SELECT * FROM Budget ORDER BY position")) revision(row).budget.push(parse(row.data));
    for (const row of rows("SELECT * FROM Approval")) revision(row)[row.kind] = parse(row.data);
    for (const row of rows("SELECT * FROM Document ORDER BY position")) {
      const owner = row.owner === "revision" ? revision(row) : state[row.owner];
      owner[row.category].push({ ...parse(row.metadata), data: Buffer.from(row.content).toString("base64") });
    }
    const current = new Map();
    const projection = log();
    for (const row of projection) {
      const all = versions.get(row.orderID);
      for (const item of all) {
        item.id = row.orderID;
        if (row.co != null) item.co = row.co;
      }
      const item = all.pop();
      if (all.length) item.revisions = all;
      if (row.customerNumber != null) item.customerNumber = row.customerNumber;
      item.history = [];
      state.records.push(item);
      current.set(item.id, item);
    }
    for (const row of rows("SELECT * FROM ActivityHistory ORDER BY position")) current.get(row.orderID).history.push(parse(row.data));
    state.tasks = rows("SELECT data FROM Task ORDER BY position").map(row => parse(row.data));
    state.rfis = rows("SELECT data FROM RFI ORDER BY position").map(row => parse(row.data));
    return {generation: project.generation,state,log:projection};
  }

  function save(state, expected, reset = false) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (generation() !== expected) throw Object.assign(new Error("Another tab saved changes. Reload before editing."),{status:409});
      // The standalone clear launcher can reset this file from a separate process.
      if (cachedGeneration !== expected) previous.clear();
      model.normalize(state);
      const next = new Map();
      function changed(key, value) {
        const hash = fingerprint(value);
        next.set(key,hash);
        return reset || previous.get(key) !== hash;
      }
      const setup = { ...state.setup }, draft = { ...state.draft };
      if (reset) db.exec("DELETE FROM ChangeOrder; DELETE FROM Document; DELETE FROM CustomerCO; DELETE FROM RFI; DELETE FROM Project;");
      const ids = new Set(state.records.map(r=>r.id));
      if (ids.size !== state.records.length || rows("SELECT orderID FROM ChangeOrder").some(r=>!ids.has(r.orderID)))
        throw new Error("Missing or duplicate contractor ID");
      if (!expected || reset) insert("Project",1,expected+1,"{}","{}");
      if (changed("project",[setup,draft])) {
        db.exec("DELETE FROM Document WHERE orderID IS NULL");
        extractFiles(setup,"setup");
        extractFiles(draft,"draft");
        query("UPDATE Project SET data=?,draft=?").run(json(setup),json(draft));
      }
      query("UPDATE Project SET generation=?").run(expected+1);
      const numbers = new Map(state.records.map(r => [model.customerKey(r.customerNumber),r.customerNumber]));
      for (const [key, values] of Object.entries(state.customerOrders)) {
        if (key !== model.customerKey(key.slice(1))) throw new Error("Invalid customer key");
        const number = numbers.get(key) || key.slice(1);
        if (changed("customer:"+key,[number,values])) query(
          "INSERT INTO CustomerCO VALUES(1,?,?,?) ON CONFLICT(customerKey) DO UPDATE SET customerNumber=excluded.customerNumber,data=excluded.data"
        ).run(key,number,json(values));
      }
      const rates = [setup.stateTax,setup.localTax,setup.equipmentTax,setup.materialMarkup,setup.fabricatorMarkup,setup.subcontractMarkup];
      state.records.forEach((record, position) => {
        if (!changed("co:"+record.id,[position,record,rates])) return;
        const prior = record.revisions || [];
        const approved = prior.length && !record.controlsApproval ? prior.length - 1 : prior.length;
        query(`INSERT INTO ChangeOrder VALUES(?,1,?,?,?,?,?)
          ON CONFLICT(orderID) DO UPDATE SET position=excluded.position,co=excluded.co,customerKey=excluded.customerKey,
            currentVersion=excluded.currentVersion,logVersion=excluded.logVersion`)
          .run(record.id,position,record.co ?? null,model.customerKey(record.customerNumber) || null,prior.length,approved);
        query("DELETE FROM CORevision WHERE orderID=?").run(record.id);
        query("DELETE FROM ActivityHistory WHERE orderID=?").run(record.id);
        prior.forEach((item,i) => saveRevision(item,i,setup,false));
        saveRevision(record,prior.length,setup,true);
        record.history.forEach((item,i) => insert("ActivityHistory",record.id,i,json(item)));
      });
      if (changed("tasks",state.tasks)) {
        db.exec("DELETE FROM Task");
        state.tasks.forEach((item,i) => insert("Task",item.id,item.record,i,json(item)));
      }
      if (changed("rfis",state.rfis)) {
        db.exec("DELETE FROM RFI");
        state.rfis.forEach((item,i) => insert("RFI",1,i,json(item)));
      }
      const projection = log();
      db.exec("COMMIT");
      previous = next;
      cachedGeneration = expected + 1;
      return {generation: expected+1,log:projection};
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return { load,save,generation,close:()=>db.close() };
}

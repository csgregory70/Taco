"use strict";

const storageKey = "taco.revisions.v1";
const today = () => new Date().toLocaleDateString("en-CA");
const money = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", useGrouping: true, minimumFractionDigits: 2, maximumFractionDigits: 2
});
const stages = ["Estimate", "Budget", "Record", "Submit", "Monitor", "Close"];
const setupTabs = ["Overview", "DOA", "Labor Rates", "Equipment Rates"];
const estimateTabs = ["Overview", "Direct Labor", "Indirect labor", "Equipment", "Materials", "Subcontractors", "Schedule", "Review", "Submit"];
const pcoApprovalTask = "approve-to-estimate";
const budgetApprovalTask = "approve-budget";
const controlsHandoffTask = "submit-to-controls";
const phaseCodeTask = "budget";
const doaTask = "doa";
const pmRole = "Project Manager";
const fresh = () => ({ setup: TacoModel.projectSetup(), records: [], rfis: [], tasks: [], draft: {} });
const projectLabel = (separator = " / ") => [
  state.setup.company && "Company " + state.setup.company, state.setup.job && "Job " + state.setup.job
].filter(Boolean).join(separator);
let storageUnavailable = false;
let state = fresh();

let view = "setup";
let setupTab = 0;
let estimateTab = 0;
let draftStep = 0;
let selected = null;
let selectedRfi = null;
let search = "";
let filter = "";
let workSearch = "";
let workStatus = "";
let logSort = null;
const collapsedLogSections = new Set();
let feedbackTimer;
const main = document.querySelector("#main");
const navigation = document.querySelector("#navigation");
const feedback = document.querySelector("#feedback");
const icons = {
  project: '<path d="M3 21h18M5 21V7l7-4 7 4v14M9 10h1m4 0h1m-6 4h1m4 0h1m-4 7v-3h2v3"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M4 15v5h16v-5"/>'
};
const icon = name => '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + "</svg>";
document.querySelector("[data-icon=project]").innerHTML = icon("project");

function escapeHTML(value = "") {
  return String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
}
const clean = value => String(value ?? "").trim();
const num = value => Number(value) || 0;
const round = value => Math.round((value + Number.EPSILON) * 100) / 100;
const dollars = value => money.format(num(value));
const currency = { type: "currency" };
const currencyDisplay = value => clean(value) === "" ? "" : dollars(value);
const rec = () => state.records.find(record => record.id === selected);
const changeNumber = record => record.co ? "CO-" + record.co : "PCO-" + record.id;
const reference = record => changeNumber(record) + " Rev " + (record.co ? record.coRevision : record.pcoRevision);
function sharedClient(path) {
  const [root, index, section, key] = path.split(".");
  if (root === "records" && section === "clientLog" && TacoModel.sharedFields.includes(key)) {
    return TacoModel.shared(state, state.records[index]);
  }
}
function read(path) {
  const shared = sharedClient(path);
  if (shared) return shared[path.split(".").at(-1)];
  return path.split(".").reduce((value, key) => value?.[key], state);
}

function lockedPCOField(path) {
  const [root, index, field] = path.split(".");
  return root === "records" && state.records[index]?.status !== "Open" &&
    ["title", "source", "identified", "scope", "basis", "cost", "days", "pcoCategory", "pcoSubcategory", "accLink", "files", "activity", "pcoRevision"].includes(field);
}

function supportingFiles(record) {
  return [...(record.files || []), ...(record.estimateFiles || [])];
}

function lockedEstimateSection(path) {
  const [root, index, section] = path.split(".");
  return root === "records" && ["pricing", "schedule"].includes(section) &&
    (state.records[index]?.status !== "Estimate" || Boolean(state.records[index]?.controlsApproval));
}

function write(path, value) {
  if (lockedEstimateSection(path)) return;
  if (lockedPCOField(path)) return;
  const keys = path.split(".");
  if (keys[0] === "records" && keys[2] === "customerNumber") {
    const record = state.records[keys[1]];
    if (customerLinkLocked(record)) throw new Error("This customer link is locked.");
    const target = state.customerOrders?.[TacoModel.customerKey(value)];
    if (target?.status === rejected || (target && state.records.some(item =>
      TacoModel.shared(state, item) === target && item.renegotiating))) {
      throw new Error("This customer CO is closed or under renegotiation.");
    }
    return TacoModel.linkCustomer(state, record, value);
  }
  const shared = sharedClient(path);
  if (shared) {
    shared[keys.at(-1)] = value;
    return;
  }
  let target = state;
  for (const key of keys.slice(0, -1)) target = target[key] ??= {};
  target[keys.at(-1)] = value;
}

function notify(message, error = false) {
  clearTimeout(feedbackTimer);
  feedback.textContent = message;
  feedback.classList.toggle("error", error);
  feedback.hidden = false;
  feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 5500);
}

function persist(message) {
  try {
    storageUnavailable = false;
    return workspace.save(message);
  } catch {
    storageUnavailable = true;
    notify("Browser storage is unavailable or full. Recent changes may be lost on reload.", true);
    return false;
  }
}

function button(label, action, options = {}) {
  const { className = "", value = "", disabled = false, symbol = "", aria = "" } = options;
  return '<button type="button" class="button ' + className + '" data-action="' + action + '" data-value="' + escapeHTML(value) + '"' +
    (disabled ? " disabled" : "") + (aria ? ' aria-label="' + escapeHTML(aria) + '"' : "") + ">" + (symbol ? icon(symbol) : "") + escapeHTML(label) + "</button>";
}
const primary = (label, action, options = {}) => button(label, action, { ...options, className: "primary" });
const actions = (...items) => '<div class="actions">' + items.join("") + "</div>";
const banner = text => '<div class="banner">' + icon("info") + "<span>" + escapeHTML(text) + "</span></div>";
const badge = (label, tone = "") => '<span class="badge ' + tone + '">' + escapeHTML(label) + "</span>";
const statusBadge = status => badge(status, status === "Closed" ? "green" : status === "Open" ? "neutral" : "");
const columns = (left, right) => '<div class="split"><div>' + left + "</div><div>" + right + "</div></div>";
const fields = (...items) => '<div class="fields">' + items.join("") + "</div>";
const details = (pairs, className = "") => '<dl class="data-list' + (className ? " " + className : "") + '">' + pairs.map(([label, value]) => "<div><dt>" + escapeHTML(label) + "</dt><dd>" + escapeHTML(value === "" || value == null ? "Pending" : value) + "</dd></div>").join("") + "</dl>";

function heading(section, title, sub = "", action = "") {
  const logPage = section === "CO Log" ? "register" : section === "RFI Log" ? "rfi" : "";
  const parent = logPage && view !== logPage
    ? '<button type="button" data-action="nav" data-value="' + logPage + '">' + escapeHTML(section) + "</button>"
    : escapeHTML(section);
  return '<div class="page-heading"><div><div class="breadcrumb">Project workspace <span aria-hidden="true">›</span> ' + parent +
    '</div><h1>' + escapeHTML(title) + "</h1>" + (sub ? '<p class="subtitle">' + escapeHTML(sub) + "</p>" : "") + "</div>" + action + "</div>";
}

function card(title, subtitle, body, action = "") {
  return '<section class="card"><header class="card-head"><div><h2>' + escapeHTML(title) + "</h2>" +
    (subtitle ? "<p>" + escapeHTML(subtitle) + "</p>" : "") + "</div>" + action + '</header><div class="card-body">' + body + "</div></section>";
}

function tabs(labels, current, action, allowed = labels.length - 1) {
  return '<nav class="tabs" aria-label="Section">' + labels.map((label, index) =>
    '<button type="button" class="tab" data-action="' + action + '" data-value="' + index + '"' +
    (index === current ? ' aria-current="page"' : "") + (index > allowed ? " disabled" : "") + ">" + escapeHTML(label) + "</button>").join("") + "</nav>";
}

function control(path, label, options = {}) {
  const { type = "text", name = "", placeholder = "", required = false, readonly = false, choices = [], value = read(path), max, min = 0, step = "any" } = options;
  const attributes = (path ? ' data-bind="' + path + '"' : "") + (name ? ' name="' + escapeHTML(name) + '"' : "") + ' aria-label="' + escapeHTML(label) + '"' +
    (required ? " required" : "") + (readonly ? " readonly" : "") + (options.disabled ? " disabled" : "") +
    (placeholder ? ' placeholder="' + escapeHTML(placeholder) + '"' : "");
  if (type === "textarea") return "<textarea" + attributes + ">" + escapeHTML(value) + "</textarea>";
  if (type === "select") return "<select" + attributes + '><option value="">' + escapeHTML(options.emptyLabel ?? "Select") + "</option>" + choices.map(choice =>
    '<option value="' + escapeHTML(choice) + '"' + (value === choice ? " selected" : "") + ">" + escapeHTML(choice) + "</option>").join("") + "</select>";
  if (type === "currency") return '<input type="text" inputmode="decimal" data-currency-min="' + min + '"' +
    attributes + ' value="' + escapeHTML(currencyDisplay(value)) + '">';
  const bounds = type === "number" ? ' min="' + min + '" step="' + step + '"' + (max == null ? "" : ' max="' + max + '"') : "";
  return '<input type="' + type + '"' + attributes + bounds + ' value="' + escapeHTML(value) + '">';
}

function field(path, label, options = {}) {
  return '<label class="field' + (options.wide ? " field-wide" : "") + '"><span>' + escapeHTML(label) +
    (options.required ? '<span class="required" aria-hidden="true">*</span>' : "") + "</span>" + control(path, label, options) + "</label>";
}
const check = (path, label) => '<label class="check"><input type="checkbox" data-bind="' + path + '"' + (read(path) ? " checked" : "") + "><span>" + escapeHTML(label) + "</span></label>";

function upload(path, label, single = false) {
  const attachments = read(path) || [];
  return '<div class="upload" data-drop="' + path + '" data-single="' + single + '">' + icon("upload") +
    '<label class="field"><span>' + escapeHTML(label) + '</span><input type="file" data-upload="' + path + '" data-single="' + single + '"' + (single ? "" : " multiple") + '></label></div>' +
    (attachments.length ? '<ul class="files">' + attachments.map((file, index) => "<li>" +
      button(file.name, "download", { className: "text compact", value: path + ":" + index }) +
      button("Remove", "remove-file", { className: "compact", value: path + ":" + index, aria: "Remove " + file.name }) + "</li>").join("") + "</ul>" : "");
}

function table(headers, rows, foot = "") {
  return '<div class="table-wrap"><table><thead><tr>' + headers.map(header => '<th scope="col">' + escapeHTML(header) + "</th>").join("") +
    "</tr></thead><tbody>" + rows.map(cells => "<tr>" + cells.map(cell => "<td>" + cell + "</td>").join("") + "</tr>").join("") +
    "</tbody>" + (foot ? "<tfoot>" + foot + "</tfoot>" : "") + "</table></div>";
}
const totalRow = (label, total, span) => '<tr><td colspan="' + span + '">' + escapeHTML(label) + '</td><td class="money">' + dollars(total) + "</td></tr>";
const rowColumns = specs => specs.map(([key, label, options]) => ({ key, label, ...options }));

function editTable(path, columns, options = {}) {
  const rows = read(path) || [];
  const { label = "Add row", calculate, group, materialType } = options;
  const visible = Array.from(rows.keys()).filter(i => !materialType || materialSection(rows[i]) === materialType);
  const amount = calculate ? ["Amount ($)"] : [];
  const numbered = group === "schedule" || Boolean(group && pricingSheets[group]);
  const entries = visible.map((index, position) => [
    ...(numbered ? [String(position + 1)] : []),
    ...columns.map(({ key, label: caption, ...settings }) => {
      if (columns === laborColumns && laborRateHours[key]) {
        settings.required = clean(rows[index][laborRateHours[key]]) !== "";
      }
      if (pricingSheets[group] === "Equipment" && equipmentPricingFields.includes(key)) {
        settings.disabled = !equipmentUnits.includes(rows[index].unit);
      }
      if (key === "tax" || key === "unit") settings.required = needsTaxSelection(group, rows[index]);
      return control(path + "." + index + "." + key, caption + " " + (position + 1), settings);
    }),
    ...(calculate ? ['<span class="money" data-line="' + path + "." + index + '">' + dollars(calculate(rows[index])) + "</span>"] : []),
    button("×", "remove-row", { value: path + ":" + index, className: "compact", aria: "Remove row " + (position + 1) })
  ]);
  return table([...(numbered ? ["Row"] : []), ...columns.map(column => column.label), ...amount, "Actions"], entries) +
    (entries.length ? "" : '<p class="empty">No entries yet.</p>') +
    '<div class="actions start">' + button(label, "add-row", { value: materialType ? path + ":" + materialType : path, symbol: "add" }) +
    (calculate ? '<strong class="money">Subtotal <span data-subtotal="' + (materialType || group) + '">' + dollars(visible.reduce((total, i) => total + calculate(rows[i]), 0)) + "</span></strong>" : "") + "</div>";
}

const taxFields = [
  ["localTax", "Local sales tax (%)"], ["stateTax", "State sales tax (%)"],
  ["equipmentTax", "Construction equipment use tax (%)"], ["materialMarkup", "Material markup (%)"],
  ["fabricatorMarkup", "Fabricator markup (%)"], ["subcontractMarkup", "Subcontract markup (%)"]
];
// General state rates checked against the November 2026 Sales Tax Institute table.
// California and Nevada use their published statewide bases, which include uniform local components.
const stateSalesTaxRates = {
  AL: ["Alabama", "4"],
  AK: ["Alaska", "0"],
  AZ: ["Arizona", "5.6"],
  AR: ["Arkansas", "6.5"],
  CA: ["California", "7.25", "https://www.ca.gov/departments/287/services/24/"],
  CO: ["Colorado", "2.9"],
  CT: ["Connecticut", "6.35"],
  DE: ["Delaware", "0"],
  FL: ["Florida", "6"],
  GA: ["Georgia", "4"],
  HI: ["Hawaii", "4"],
  ID: ["Idaho", "6"],
  IL: ["Illinois", "6.25"],
  IN: ["Indiana", "7"],
  IA: ["Iowa", "6"],
  KS: ["Kansas", "6.5"],
  KY: ["Kentucky", "6"],
  LA: ["Louisiana", "5", "https://rates.salestaxportal.com/public"],
  ME: ["Maine", "5.5"],
  MD: ["Maryland", "6"],
  MA: ["Massachusetts", "6.25"],
  MI: ["Michigan", "6"],
  MN: ["Minnesota", "6.875"],
  MS: ["Mississippi", "7"],
  MO: ["Missouri", "4.225"],
  MT: ["Montana", "0"],
  NE: ["Nebraska", "5.5"],
  NV: ["Nevada", "6.85", "https://tax.nv.gov/tax-types/sales-tax-use-tax/"],
  NH: ["New Hampshire", "0"],
  NJ: ["New Jersey", "6.625"],
  NM: ["New Mexico", "4.875", "https://www.tax.newmexico.gov/all-nm-taxes/current-historic-tax-rates-overview/gross-receipts-tax-rates/"],
  NY: ["New York", "4"],
  NC: ["North Carolina", "4.75"],
  ND: ["North Dakota", "5"],
  OH: ["Ohio", "5.75"],
  OK: ["Oklahoma", "4.5"],
  OR: ["Oregon", "0"],
  PA: ["Pennsylvania", "6"],
  RI: ["Rhode Island", "7"],
  SC: ["South Carolina", "6"],
  SD: ["South Dakota", "4.2"],
  TN: ["Tennessee", "7"],
  TX: ["Texas", "6.25", "https://gis.cpa.texas.gov/search/"],
  UT: ["Utah", "4.85", "https://tax.utah.gov/business/sales-tax/sales/rates/"],
  VT: ["Vermont", "6"],
  VA: ["Virginia", "4.3"],
  WA: ["Washington", "6.5"],
  WV: ["West Virginia", "6"],
  WI: ["Wisconsin", "5"],
  WY: ["Wyoming", "4"]
};
const stateCodes = new Map(Object.entries(stateSalesTaxRates).flatMap(([code, [name]]) => [[code, code], [name.toUpperCase(), code]]));
const stateNames = [...stateCodes.keys()].join("|");
const postalCode = "\\d{5}(?:-\\d{4})?";
const addressState = new RegExp("(?:,\\s*(" + stateNames + ")(?:[,\\s]+" + postalCode + ")?|\\s+(" + stateNames + ")[,\\s]+" + postalCode + ")$", "i");

function updateTaxLookup() {
  const link = document.querySelector("#tax-rate-lookup");
  if (!link) return false;
  const address = clean(state.setup.projectAddress).replace(/[,\s]+(?:US|USA|United States(?: of America)?)$/i, "");
  const match = address.match(addressState);
  const code = match ? stateCodes.get((match[1] || match[2]).toUpperCase()) : "";
  const [name, rate = "", locator] = stateSalesTaxRates[code] || [];
  const canFill = state.setup.stateTaxSource || clean(state.setup.stateTax) === "";
  const source = code || "";
  const changed = Boolean(canFill && (clean(state.setup.stateTax) !== rate || clean(state.setup.stateTaxSource) !== source));
  if (changed) {
    state.setup.stateTax = rate;
    state.setup.stateTaxSource = source;
    main.querySelector('[data-bind="setup.stateTax"]').value = rate;
  }
  const hint = document.querySelector("#tax-rate-lookup-hint");
  if (!name) {
    link.removeAttribute("href");
    link.setAttribute("aria-disabled", "true");
    link.textContent = "Look up tax rates";
    hint.textContent = "Enter the project address with its state and ZIP to fill the general state rate.";
  } else {
    link.href = locator || "https://taxadmin.org/tax-agencies/";
    link.textContent = locator ? "Look up tax rates" : "Find state tax agency";
    link.removeAttribute("aria-disabled");
    const rateNote = code === "HI" ? "Hawaii’s default is the general excise tax rate." :
      code === "NM" ? "New Mexico’s default is the state gross receipts tax base." :
      rate === "0" ? name + " has no statewide general sales tax." :
      name + "’s general state rate is " + rate + "%.";
    hint.textContent = rateNote + " Verify the project rate and enter any additional local tax.";
  }
  return changed;
}
const commercialsVP = "Business Unit VP of Pre-Construction and Commercials";
const approvalBands = [
  { limit: 150000, roles: ["Project Manager"] },
  { limit: 250000, roles: ["Director of Projects, Power", "Civil/Mechanical Regional Operations Manager"] },
  { limit: 1000000, roles: ["Power Senior Director of Project Management", "Division VP of Mechanical Operations"] },
  { limit: 1500000, roles: ["Division SVP of Mechanical, Power & Water", "Division VP of Civil", "Division VP of Industrial", commercialsVP] },
  { limit: 3750000, roles: ["Business Unit Senior VP"] },
  { limit: 5000000, roles: ["Business Unit President"] },
  { limit: 35000000, roles: ["Segment Group President"] },
  { limit: 50000000, roles: ["Chief Operations Officer"] },
  { limit: Infinity, roles: ["Chief Executive Officer"] }
];
const pmLimit = approvalBands[0].limit;
const commercialsReviewThreshold = approvalBands.find(band => band.roles.includes(commercialsVP)).limit;
function eligibleApprovers(value) {
  if (!clean(value)) return [];
  const amount = Math.abs(num(value));
  if (amount <= pmLimit) return approvalBands[0].roles;
  return approvalBands.filter(band => band.limit >= amount).flatMap(band => band.roles);
}

function packageApprovals(record, path) {
  const buttons = (role, disabled) => '<div class="pm-actions">' +
    primary("Email", "email-package", { value: role, disabled, aria: "Email " + role }) +
    button("Record response", "package-response", { value: role, disabled, aria: "Record response from " + role }) + '</div>';
  const pm = '<strong>Project Manager</strong>' +
    (record.pmApproved ? " " + badge("Approved " + record.pmApproved, "green") : "") +
    buttons("PM", Boolean(record.pmApproved));
  if (Math.abs(num(record.customerValue)) <= pmLimit) return pm;
  const choices = eligibleApprovers(record.customerValue);
  return pm + '<hr class="divider">' + field(path + ".doaApprover", "Additional DOA approver", {
    type: "select", choices, disabled: choices.length < 2
  }) + buttons("DOA approver", !record.pmApproved || !choices.includes(record.doaApprover));
}
const wholeDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function approvalSteps(approver = "", needsCommercials = false) {
  const internal = [approver, needsCommercials ? "Commercials VP review and signature" : ""].filter(Boolean).join(" + ");
  return ["PCM", "Project Manager", internal, "Customer"].filter(Boolean).join(" → ");
}

function routeFor(value) {
  if (clean(value) === "") return "Pending customer change order value";
  const amount = Math.abs(num(value));
  return approvalSteps(amount > pmLimit ? eligibleApprovers(amount)[0] : "", amount > commercialsReviewThreshold);
}

function doaGuidance() {
  const rows = approvalBands.map(({ limit, roles }, index) => {
    const range = index ? "Over " + wholeDollars.format(approvalBands[index - 1].limit) +
      (Number.isFinite(limit) ? " through " + wholeDollars.format(limit) : "") : "Up to " + wholeDollars.format(limit);
    const namedApprover = index && roles.length === 1 ? roles[0] : index ? "Applicable approver" : "";
    return [escapeHTML(range), roles.map(escapeHTML).join("<br>"), escapeHTML(approvalSteps(namedApprover, limit > commercialsReviewThreshold))];
  });
  return card("Customer change order approval workflows", "PES Delegation of Authority · 000-LT-000-0002 · Rev. 1 · May 1, 2026 · pages 1–4",
    table(["Customer change order value", "Roles at this approval limit", "Approval workflow"], rows) +
    '<div class="stack"><p class="small">The PCM prepares the package. The Project Manager approves every change. Above ' + wholeDollars.format(pmLimit) + ', obtain one additional approval from an authorized role for your division before sending to the customer.</p>' +
    '<p class="small"><strong>Footnote E.</strong> Every change order over $1.5 million requires review and signature by the ' + escapeHTML(commercialsVP) + '.</p>' +
    '<p class="small"><strong>Customer point of contact.</strong> ' + escapeHTML(state.setup.contact || "Enter the contact on the Setup Overview.") + "</p></div>");
}

function renderSetup() {
  let contents;
  if (setupTab === 0) {
    const customer = fields(
      field("setup.company", "Company number"), field("setup.job", "Primoris project number"),
      field("setup.projectTitle", "Project title"), field("setup.customer", "Customer name"),
      field("setup.contractNumber", "Customer contract number"), field("setup.workOrder", "Customer work order", { placeholder: "If applicable" }),
      field("setup.purchaseOrder", "Purchase order number", { placeholder: "If applicable" }), field("setup.contact", "Customer point of contact"),
      field("setup.projectAddress", "Project address", { placeholder: "Street, city, state, ZIP" }), field("setup.customerAddress", "Customer address", { placeholder: "Street, city, state, ZIP" }),
      field("setup.noticeDays", "Contract notice period (calendar days)", { type: "number", step: 1 }),
      field("setup.clauses", "Entitlement and notice clauses"),
      field("setup.pmEmail", "Project Manager email", { type: "email" }),
      field("setup.projectControlsEmail", "Project Controls email", { type: "email", placeholder: "Email for phase-code requests" })
    );
    const documents = [["contract", "Executed contract"], ["org", "Project org chart"], ["pesOrg", "PES corporate org chart"], ["notice", "Customer notification template"]];
    contents = '<div class="split setup-overview">' +
      card("Project and customer details", "Project records and executed contract", customer) +
      card("Taxes and contract markups", "Enter verified rates from the project location and contract.",
        fields(...taxFields.map(([key, label]) => field("setup." + key, label, { type: "number" }))) +
        '<hr class="divider"><a id="tax-rate-lookup" class="button" target="_blank" rel="noopener noreferrer" aria-describedby="tax-rate-lookup-hint">Look up tax rates</a>' +
        '<p id="tax-rate-lookup-hint" class="hint"></p>' +
        '<a class="small" href="https://www.salestaxinstitute.com/resources/rates" target="_blank" rel="noopener noreferrer">State rate reference</a>') +
      card("Project documents", "", '<div class="fields">' + documents.map(([key, label]) => upload("setup." + key, label, true)).join("") + "</div>") +
      card("Customer change form", "Attach the customer's form if required by the contract.", upload("setup.customerForm", "Choose form or drop it here", true)) +
      "</div>";
  } else if (setupTab === 1) {
    contents = doaGuidance();
  } else {
    const labor = setupTab === 2;
    const rateColumns = rowColumns([[ "name", labor ? "Labor classification" : "Equipment description"], ...["Hourly", "Daily", "Weekly", "Monthly"].map(period => [period.toLowerCase(), period + " ($)", currency])]);
    contents = card(setupTabs[setupTab], "Enter the applicable billing periods from the executed contract.", editTable("setup." + (labor ? "labor" : "equipment"), rateColumns));
  }
  const setupActions = setupTab === 1 ? "" : primary("Save setup", "save-setup");
  return heading("Setup", "Project Change Setup", projectLabel(), setupActions) +
    '<div class="summary">' + badge("Project open", "green") + '</div>' + tabs(setupTabs, setupTab, "setup-tab") + contents;
}

const notSubmitted = "NOT SUBMITTED";
const rejected = "REJ / VOID";
const clientStatuses = [
  "Approved / Entered in Viewpoint", "Approved / Not Entered in Viewpoint",
  "Submitted / Awaiting Approval", notSubmitted, rejected
];
const clientCurrency = currencyDisplay;
const clientColumns = [
  "Line No.", "Phase Code", "CO #", "Client CO #", "Type", "Status", "Title", "Description", "Rev",
  "$ Value", "Delay Days", "Date", "Submittal Recipient(s)", "Work Start Date", "Work Completion Date",
  "Verbal / Written", "Date", "Approved $ Value", "Date", "Approved By", "Date", "Submittal Recipient(s)",
  "Amend. #", "Receipt Date", "$ Awaiting Amend."
];
const clientSections = [
  { key: "info", title: "Initial Submittal Information", start: 0, end: 9, subgroups: [[9, ""]] },
  { key: "initial", title: "Initial Submittal · Extra Work Request – Estimated Cost", start: 9, end: 17,
    subgroups: [[2, "CO Estimate"], [4, "Transmit to Client"], [2, "Preliminary Approval"]] },
  { key: "approved", title: "Completed Extra Work Request Approved – Cost Detail", start: 17, end: 20,
    subgroups: [[3, "Final Received from Client"]] },
  { key: "billing", title: "Contract Amendment / Billing", start: 20, end: 25,
    subgroups: [[2, "Transmit to Client"], [2, "Fully Executed Amend."]] }
];
const logEstimateFields = [
  { key: "directHours", label: "Direct Man Hours", hours: true },
  { key: "directLabor", label: "Direct Labor $" },
  { key: "indirectHours", label: "Indirect Manhours", hours: true },
  { key: "indirectLabor", label: "Indirect Labor $" },
  { key: "equipment", label: "Const Equip $" },
  { key: "directMaterials", label: "Direct Materials $" },
  { key: "indirectMaterials", label: "Indirect Materials $" },
  { key: "fabrication", label: "Fab $" },
  { key: "subcontracts", label: "Sub $" }
];
const createdHeading = "Date / Time Created";
const logColumns = [
  ...clientColumns.slice(0, 7), "Description of Change", "Rev #", createdHeading, "PCO Category", "PCO Subcategory",
  ...logEstimateFields.map(field => field.label),
  "Revenue $ Value", "Actual Cost Spent to Date", "% Success", "Adjusted Revenue $ Value", ...clientColumns.slice(10)
];
const logSections = [
  { ...clientSections[0], end: 21, subgroups: [[21, ""]], collapsedColumns: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { ...clientSections[1], start: 21, end: 32,
    subgroups: [[5, "CO Estimate"], [4, "Transmit to Client"], [2, "Preliminary Approval"]],
    collapsedColumns: [21, 25, 26, 27, 28, 29, 30, 31], collapsedLabels: { 21: "$ Value" },
    collapsedSubgroups: clientSections[1].subgroups },
  { ...clientSections[2], start: 32, end: 35 },
  { ...clientSections[3], start: 35, end: 40 }
];
const sortableLogColumns = new Map([
  [1, ({ record }) => phaseCodes(record)],
  [2, ({ record }) => record.fcn || changeNumber(record)],
  [3, ({ record }) => record.customerNumber],
  [4, ({ record }) => record.basis],
  [5, ({ entry }) => entry.status],
  [9, ({ record }) => record.createdAt],
  [10, ({ record }) => record.pcoCategory],
  [11, ({ record }) => record.pcoSubcategory]
]);
const logCollator = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });

function logVersion(record) {
  if (!record.co || (!record.controlsApproval && !record.revisions?.length)) return record;
  const approved = record.controlsApproval ? record : record.revisions.at(-1);
  return { ...record, ...approved, customerNumber: record.customerNumber, clientLog: record.clientLog,
    scope: approved.estimateScope ?? approved.scope,
    customerValue: changeOrderValue(approved) };
}

function clientEntry(record) {
  const client = TacoModel.client(state, record);
  const signedDate = !record.customerNumber && record.customerEvidence === "Signed change order" ? record.customerDate : "";
  const directiveDate = record.customerEvidence === "Written change directive" ? record.customerDate : "";
  const approvalDate = client.approvalDate || signedDate;
  const status = client.status || (approvalDate ? clientStatuses[1] : client.sentDate ? clientStatuses[2] : clientStatuses[3]);
  return {
    ...client, status, approvalDate, value: clean(record.customerValue) === "" ? record.cost : record.customerValue,
    delay: client.delayDays ?? record.days, completionDate: client.completionDate || record.completed,
    preliminaryDate: client.preliminaryDate || directiveDate,
    preliminaryType: client.preliminaryType || (directiveDate ? "Written" : "")
  };
}

function adjustedRevenue(entry) {
  if (entry.status === rejected) return 0;
  const pending = entry.status === clientStatuses[2] || entry.status === clientStatuses[3];
  return num(entry.value) * (pending ? num(entry.success) / 100 : 1);
}

function logEstimateValues(record) {
  const entered = record.clientLog?.testEstimate || {};
  const row = workspace.logRow(record.id) || estimateComponents(record);
  return logEstimateFields.map(spec => ({ ...spec,
    value: clean(entered[spec.key]) === "" ? row[spec.key] ?? "" : entered[spec.key] }));
}

function estimateComponents(record) {
  const pricing = record.pricing || {};
  const hours = group => {
    const rows = pricing[group] || [];
    return rows.some(row => clean(row.st) !== "" || clean(row.ot) !== "")
      ? round(rows.reduce((total, row) => total + num(row.st) + num(row.ot), 0)) : "";
  };
  const cost = (group, rows = pricing[group] || []) =>
    rows.length ? round(rows.reduce((total, row) => total + lineCost(group, row, record.approvedRates), 0)) : "";
  const costsByType = (group, type) => cost(group, (pricing[group] || []).filter(row =>
    (group === "materials" ? materialSection(row) : row.type) === type));
  const equipmentCosts = ["owned", "motor", "other"].map(group => cost(group)).filter(value => value !== "");
  return {
    directHours: hours("direct"), directLabor: cost("direct"),
    indirectHours: hours("indirect"), indirectLabor: cost("indirect"),
    equipment: equipmentCosts.length ? round(equipmentCosts.reduce((total, value) => total + value, 0)) : "",
    directMaterials: costsByType("materials", "Direct"), indirectMaterials: costsByType("materials", "Indirect"),
    fabrication: costsByType("vendors", "Fabricator"), subcontracts: costsByType("vendors", "Subcontract")
  };
}

function clientTotals() {
  const buckets = clientStatuses.map(status => ({ status, count: 0, value: 0, delay: 0, adjusted: 0 }));
  for (const record of state.records) {
    const entry = clientEntry(logVersion(record));
    const bucket = buckets.find(item => item.status === entry.status) || buckets[3];
    bucket.count += 1;
    bucket.value += num(entry.value);
    bucket.delay += num(entry.delay);
    bucket.adjusted += adjustedRevenue(entry);
  }
  const total = buckets.reduce((sum, item) => ({
    count: sum.count + item.count, value: sum.value + item.value, delay: sum.delay + item.delay
  }), { count: 0, value: 0, delay: 0 });
  return { buckets, total };
}

function clientDashboard(buckets, total, printing = false) {
  const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
  const printColumns = ["Adjusted Cost", "% Success"];
  return table(["Status", "Totals", "No. of EWRs", "% of Total (Count)", "Delay Days", ...(printing ? printColumns : [])], [
    ["<strong>Total</strong>", dollars(total.value), total.count, "", total.delay,
      ...(printing ? [dollars(buckets.reduce((sum, item) => sum + item.adjusted, 0)), ""] : [])],
    ...buckets.map(item => [escapeHTML(item.status), dollars(item.value), item.count,
      percent.format(total.count ? item.count / total.count : 0), item.delay,
      ...(printing ? [dollars(item.adjusted), item.value ? percent.format(item.adjusted / item.value) : ""] : [])])
  ]);
}

const contractValueFields = [
  ["originalContractValue", "Original Contract Value"],
  ["currentContractValue", "Current Contract Value"],
  ["projectedContractValue", "Projected Contract Value"]
];
const contractValueKeys = new Set(contractValueFields.map(([key]) => key));

function clientContractTotals(buckets) {
  const { originalContractValue: original, currentContractValue, projectedContractValue } = state.setup;
  const current = clean(currentContractValue) ? currentContractValue :
    (clean(original) ? round(num(original) + buckets[0].adjusted) : "");
  const projected = clean(projectedContractValue) ? projectedContractValue :
    (clean(current) ? round(num(current) + buckets[1].adjusted + buckets[2].adjusted) : "");
  return { originalContractValue: original, currentContractValue: current, projectedContractValue: projected };
}

function logNoteLines() {
  return state.setup.clientNotes ? state.setup.clientNotes.split(/\r?\n/) : [];
}

function renderLogNotes() {
  return logNoteLines().map((line, index) => '<div class="register-note-line">' +
    button("…", "edit-log-note", { className: "register-row-action", value: index, aria: "Edit log note " + (index + 1) }) +
    "<span>" + escapeHTML(line) + "</span></div>").join("") || "-";
}

function clientFooter(buckets, total, printing = false) {
  const values = clientContractTotals(buckets);
  const valueRows = contractValueFields.map(([key, label]) => {
    if (printing) return [label, clientCurrency(values[key]), ""];
    return [label,
      control("setup." + key, label[0] + label.slice(1).toLowerCase() + " (USD)", { ...currency, value: values[key] }), ""];
  });
  const logo = printing ? '<div class="print-register-logo"><img src="' +
    escapeHTML(document.querySelector(".brand-logo").getAttribute("src")) + '" alt="PSC Primoris"></div>' : "";
  return '<div class="split register-footer">' + logo + card("Contract value and status totals", "",
    table(["Status", "Total", "Delay Days"], [
      ...buckets.map(item => [escapeHTML(item.status), dollars(item.value), item.delay]),
      ["<strong>Total</strong>", dollars(total.value), total.delay],
      ...valueRows
    ])) + card("Notes", "", printing ? '<p class="register-notes">' + escapeHTML(state.setup.clientNotes || "-") + "</p>"
      : '<div class="register-notes">' + renderLogNotes() + "</div>",
      printing ? "" : button("…", "add-log-note", { className: "register-row-action", aria: "Add log note" })) + "</div>";
}

function clientRegisterHeader(sections, printing) {
  const headingCells = sections.map(({ key, title, columns, collapsedColumns, collapsed }) => {
    const heading = collapsedColumns
      ? '<button type="button" class="register-section-toggle" data-action="toggle-log-section" data-value="' + key +
        '" aria-expanded="' + !collapsed + '">' + escapeHTML(title) + "</button>"
      : escapeHTML(title);
    return '<th colspan="' + columns.length + '">' + heading + "</th>";
  });
  const subgroupCells = sections.map(({ key, subgroups, collapsedSubgroups, columns, headings, collapsed }) => {
    const color = ' class="register-' + key + '"';
    const groups = collapsed ? collapsedSubgroups || [[columns.length, ""]] : subgroups;
    const cells = groups.map(([span, label]) => label
      ? '<th colspan="' + span + '"' + color + ">" + escapeHTML(label) + "</th>"
      : '<td colspan="' + span + '"' + color + "></td>").join("");
    return cells + (key === "billing" ? '<th scope="col" rowspan="2"' + color + ">" + escapeHTML(headings.at(-1)) + "</th>" : "");
  });
  const columnCells = sections.flatMap(({ key, headings, columns }) => {
    const labels = key === "billing" ? headings.slice(0, -1) : headings;
    return labels.map((label, index) => {
      const column = columns[index];
      const sortable = !printing && sortableLogColumns.has(column);
      const direction = sortable && logSort?.column === column ? ' aria-sort="' + logSort.direction + '"' : "";
      const heading = sortable ? button(label, "sort-log", { className: "register-column-sort", value: column }) : escapeHTML(label);
      return '<th scope="col" class="register-' + key + '"' + direction + ">" + heading + "</th>";
    });
  });
  return "<thead><tr>" + headingCells.join("") + "</tr><tr>" + subgroupCells.join("") + "</tr>" +
    (columnCells.length ? "<tr>" + columnCells.join("") + "</tr>" : "") + "</thead>";
}

const controlsStatus = "Submitted to Project Controls";

function registerRows(all = false) {
  const labels = all ? clientColumns : logColumns;
  const sections = (all ? clientSections : logSections).map(section => {
    const collapsed = Boolean(section.collapsedColumns && collapsedLogSections.has(section.key));
    const columns = collapsed ? section.collapsedColumns
      : Array.from({ length: section.end - section.start }, (_, index) => section.start + index);
    const headings = columns.map(index => (collapsed && section.collapsedLabels?.[index]) || labels[index]);
    return { ...section, collapsed, columns, headings };
  });
  const visibleColumns = sections.flatMap(section => section.columns);
  const columnCount = visibleColumns.length;
  const matches = state.records.map((current, index) => {
    const record = logVersion(current);
    const entry = clientEntry(record);
    if (!all && !current.renegotiating && ["Budget", "Record"].includes(record.status) && entry.status === notSubmitted) {
      entry.status = controlsStatus;
    }
    return { record, current, entry, line: index + 1 };
  }).filter(({ record, entry }) => {
    const text = [reference(record), "PCO-" + record.id, record.fcn, record.title, record.customerNumber,
      entry.amendmentNumber, phaseCodes(record), record.pcoCategory, record.pcoSubcategory].join(" ").toLowerCase();
    return all || ((!filter || filter === entry.status) && text.includes(search.trim().toLowerCase()));
  });
  if (!all && logSort) {
    const valueFor = sortableLogColumns.get(logSort.column);
    const direction = logSort.direction === "descending" ? -1 : 1;
    matches.sort((left, right) => {
      const a = clean(valueFor(left));
      const b = clean(valueFor(right));
      if (!a || !b) return Number(!a) - Number(!b);
      return direction * logCollator.compare(a, b);
    });
  }
  const rows = matches.map(({ record, current, entry, line }) => {
    const values = [record.customerNumber, record.basis, entry.status, record.title, record.scope, record.coRevision || record.pcoRevision,
      clientCurrency(entry.value), entry.delay, entry.sentDate, entry.sentTo, entry.startDate, entry.completionDate,
      entry.preliminaryType, entry.preliminaryDate, clientCurrency(entry.approvedValue), entry.approvalDate, entry.approvedBy,
      entry.amendmentSentDate, entry.amendmentSentTo, entry.amendmentNumber, entry.amendmentReceipt, clientCurrency(entry.awaitingAmendment)];
    const menuId = "log-actions-" + line;
    const lineCell = all ? line : '<div class="register-line">' +
      '<button type="button" class="button register-row-action" popovertarget="' + menuId +
      '" aria-label="Actions for ' + escapeHTML(reference(record)) + '">…</button>' +
      '<div class="log-actions" id="' + menuId + '" popover>' +
      button(current.status === "Open" ? "Revise PCO" : "Rev", "open-revision",
        { className: "text compact", value: current.id, disabled: !canRevise(current) }) +
      (current.co ? button("Revision History", "revision-history", { className: "text compact", value: current.id }) : "") +
      button("Customer details", "client-edit", { className: "text compact", value: record.id }) +
      "</div><span>" + line + "</span></div>";
    const number = escapeHTML(record.fcn || changeNumber(record));
    const change = all ? number : '<button class="row-link" type="button" data-action="open" data-value="' + record.id +
      '">' + number + "</button>";
    if (!all) {
      values.splice(7, 0, clientCurrency(record.actual), clean(entry.success) === "" ? "" : entry.success + "%",
        clean(entry.value) === "" ? "" : dollars(adjustedRevenue(entry)));
      values.splice(6, 0, formatCreated(record.createdAt), record.pcoCategory, record.pcoSubcategory,
        ...logEstimateValues(record).map(({ value, hours }) => hours ? value : clientCurrency(value)));
    }
    const contents = [lineCell, escapeHTML(phaseCodes(record)), change, ...values.map(escapeHTML)];
    if (!all) contents[3] = control("records." + (line - 1) + ".customerNumber", "Customer change number for " + changeNumber(record),
      { readonly: customerLinkLocked(current) });
    const cells = visibleColumns.map(column => {
      const style = column === 6 || column === 7 ? ' class="register-description"' : column >= 8 ? ' class="register-value"' : "";
      return "<td" + style + ">" + contents[column] + "</td>";
    });
    return "<tr>" + cells.join("") + "</tr>";
  });
  const columnWidths = [2.2, 3.4, 2.8, 2.5, 2.3, 4.6, 5.1, 9.7, 2, 4.7, 4, 3.8, 5.2, 4.2, 4.2, 4.8, 4.8, 5, 3.8, 3.1, 3.3, 4.1, 2.5, 3.6, 4.3];
  const colgroup = all ? "<colgroup>" + columnWidths.map(width => '<col style="width:' + width + '%">').join("") + "</colgroup>" : "";
  if (all) {
    const blankRow = '<tr class="print-register-blank" aria-hidden="true">' + "<td></td>".repeat(columnCount) + "</tr>";
    rows.push(blankRow.repeat(Math.max(0, 34 - rows.length)));
  }
  return '<div class="table-wrap"><table class="client-grid" style="--client-column-count:' + columnCount + '" aria-label="Client change order log">' +
    colgroup + clientRegisterHeader(sections, all) + "<tbody>" + (rows.length ? rows.join("") : '<tr><td colspan="' + columnCount + '" class="empty">' +
      (state.records.length ? "No matching changes." : "No changes recorded.") + "</td></tr>") + "</tbody></table></div>";
}

function refreshCustomerLink(input) {
  // Keep the active row controls in place so a click that commits the number still works.
  const updated = document.createElement("template");
  updated.innerHTML = registerRows();
  const row = updated.content.querySelector('[data-bind="' + input.dataset.bind + '"]')?.closest("tr");
  if (row) {
    const cells = input.closest("tr").cells;
    cells[0].querySelector('[data-action="open-revision"]').disabled = row.querySelector('[data-action="open-revision"]').disabled;
    for (let i = 4; i < cells.length; i++) cells[i].textContent = row.cells[i].textContent;
  } else {
    main.querySelector("#register-results").replaceChildren(updated.content);
  }
  const { buckets, total } = clientTotals();
  main.querySelector(".register-overview .card:last-child .card-body").innerHTML = clientDashboard(buckets, total);
  main.querySelector(".register-footer").outerHTML = clientFooter(buckets, total);
}

function refreshLogFromControl(action, value) {
  const results = main.querySelector("#register-results");
  const scrollLeft = results.firstElementChild.scrollLeft;
  results.innerHTML = registerRows();
  results.firstElementChild.scrollLeft = scrollLeft;
  results.querySelector('[data-action="' + action + '"][data-value="' + value + '"]').focus({ preventScroll: true });
}

function clientProjectDetails() {
  return details([
    ["Job number", state.setup.job], ["Project title", state.setup.projectTitle],
    ["Contract / PO / WO", [state.setup.contractNumber, state.setup.purchaseOrder, state.setup.workOrder].filter(clean).join(" / ")]
  ]);
}

function renderPrintRegister() {
  const { buckets, total } = clientTotals();
  return '<div class="split register-overview">' + card("Project Change Order Log", "", clientProjectDetails()) +
    card("Dashboard", "", clientDashboard(buckets, total, true)) + "</div>" +
    registerRows(true) + clientFooter(buckets, total, true);
}

function renderRfiLog() {
  const rows = (state.rfis || []).map((entry, index) => [
    escapeHTML(entry.number), escapeHTML(entry.subject), formatCreated(entry.createdAt), escapeHTML(entry.submitted), statusBadge(entry.status),
    button("Edit", "edit-rfi", { className: "compact", value: index, aria: "Edit RFI " + entry.number })
  ]);
  return heading("RFI Log", "RFI Log", "", primary("Add RFI", "edit-rfi", { symbol: "add" })) +
    card("Requests for information", "", rows.length
      ? table(["RFI number", "Subject", createdHeading, "Date submitted", "Status", "Actions"], rows)
      : '<p class="empty">No RFIs recorded.</p>');
}

function renderRfiForm() {
  const entry = state.rfis?.[selectedRfi];
  return heading("RFI Log", entry ? "Edit RFI" : "Add RFI") +
    card("RFI details", "", '<form id="rfi-form">' + fields(
      field("", "RFI number", { name: "number", required: true, value: entry?.number || "" }),
      field("", "Subject", { name: "subject", required: true, value: entry?.subject || "" }),
      field("", "Date submitted", { name: "submitted", type: "date", value: entry?.submitted ?? today() }),
      field("", "Status", { name: "status", type: "select", required: true, choices: ["Open", "Answered", "Closed"], value: entry?.status || "Open" })
    ) + actions(button("Cancel", "nav", { value: "rfi" }), '<button type="submit" class="button primary">Save RFI</button>') + "</form>");
}

function renderRegister() {
  const { buckets, total } = clientTotals();
  const controls = '<div class="register-controls">' +
    button("Print / Save PDF", "print-register") + primary("Identify a deviation", "deviation", { symbol: "add" }) + "</div>";
  return '<div class="client-register">' + heading("CO Log", "Project Change Order Log", "", controls) +
    '<div class="split register-overview">' + card("Project information", "", clientProjectDetails()) +
    card("Dashboard", "", clientDashboard(buckets, total)) + "</div>" +
    '<div class="filter-bar"><input type="search" id="register-search" aria-label="Search CO Log" placeholder="Search by title, change number, phase code, category or subcategory" value="' +
    escapeHTML(search) + '"><select id="register-filter" aria-label="Filter by status"><option value="">All statuses</option>' +
    [...clientStatuses, controlsStatus].map(status => '<option' + (filter === status ? " selected" : "") + ">" + escapeHTML(status) + "</option>").join("") +
    '</select></div><div id="register-results">' + registerRows() + "</div>" + clientFooter(buckets, total) +
    '<dialog id="log-notes-dialog" aria-labelledby="log-notes-title"><form id="log-note-form" method="dialog">' +
    '<h2 id="log-notes-title">Add Log Note</h2><label class="field"><span>Note</span>' +
    '<input id="log-notes-input" type="text" required autofocus></label>' +
    actions(button("Cancel", "cancel-log-note"), '<button class="button primary">Save note</button>') +
    '</form></dialog><section id="print-register" aria-label="Printable change order log"></section></div>';
}

function renderClientDetails() {
  const record = rec();
  const path = "records." + state.records.indexOf(record);
  const client = path + ".clientLog.";
  const entry = clientEntry(record);
  const approved = customerApproved(record);
  const statuses = approved ? clientStatuses.slice(0, 2) : record.renegotiating ? [notSubmitted, rejected] : clientStatuses;
  const number = record.customerNumber;
  const count = number && state.records.filter(item =>
    TacoModel.customerKey(item.customerNumber) === TacoModel.customerKey(number)).length;
  const hint = number ? "Customer CO " + number + " · Shared across " + count + " linked change order" + (count === 1 ? "" : "s")
    : "Applies to this change only. Enter a Client CO # in the log to link changes.";
  return heading("CO Log", "Customer details", reference(record) + " · " + record.title,
    button("Back to CO Log", "nav", { value: "register" })) +
    columns(card("Customer approvals and amendment", hint, fields(
      field("", "Client status", { type: "select", name: "clientStatus", choices: statuses,
        value: read(client + "status"), disabled: record.voided, emptyLabel: "Automatic" }),
      field(client + "sentDate", "Initial submittal date", { type: "date", readonly: Boolean(entry.sentDate) }),
      field(client + "sentTo", "Initial submittal recipients", { wide: true }),
      field(client + "preliminaryType", "Preliminary approval type", { type: "select", choices: ["Verbal", "Written"], value: entry.preliminaryType }),
      field(client + "preliminaryDate", "Preliminary approval date", { type: "date", value: entry.preliminaryDate }),
      field(client + "approvalDate", "Final approval date", { type: "date", value: entry.approvalDate,
        readonly: Boolean(record.renegotiating || record.voided || entry.approvalDate) }),
      field(client + "approvedBy", "Approved by"),
      field(client + "amendmentSentDate", "Amendment submittal date", { type: "date" }),
      field(client + "amendmentSentTo", "Amendment submittal recipients"),
      field(client + "amendmentNumber", "Amendment number"),
      field(client + "executionDate", "Execution date", { type: "date" }),
      field(client + "amendmentReceipt", "Executed amendment receipt date", { type: "date" })
    )), card(reference(record), "Applies only to this contractor change", fields(
      field(client + "approvedValue", "Approved value (USD)", currency),
      field(client + "awaitingAmendment", "Awaiting amendment (USD)", currency),
      field(client + "delayDays", "Delay days", { type: "number", min: -36500, step: 1, value: entry.delay }),
      field(client + "success", "Success estimate (%)", { type: "number", max: 100 }),
      field(client + "startDate", "Work start date", { type: "date" }),
      field(client + "completionDate", "Work completion date", { type: "date", value: entry.completionDate })
    ))) + actions(primary("Save client details", "save-client"));
}

function renderDeviation() {
  return heading("CO Log", "Identify a Deviation", "Record what changed and the affected work.") +
    '<div class="open-change">' + columns(card("User-identified change", "", fields(
      field("draft.source", "Potential change source", { placeholder: "RFI, customer directive, drawing revision, etc.", required: true, wide: true }),
      field("draft.scope", "Observation", { type: "textarea", placeholder: "Describe the deviation from the approved baseline.", required: true, wide: true })
    ) + actions(primary("Create PCO", "start-pco"))),
    card("Monitored sources", "", table(["Source", "Availability"], [["Customer procurement in the schedule", "Planned"], ["Other configured sources", "Requires Foundry"]]) +
      '<p class="small">Live alerts and Foundry assistance require a connected environment.</p>')) + '</div>';
}

function noticeDate(record) {
  if (!record.identified || clean(state.setup.noticeDays) === "") return "Pending identification date or contract notice period";
  const date = new Date(record.identified + "T00:00:00Z");
  if (!Number.isFinite(date.getTime())) return "Pending";
  date.setUTCDate(date.getUTCDate() + num(state.setup.noticeDays));
  return date.toISOString().slice(0, 10);
}

const { pcoCategories } = TacoModel;
function subcategoryField(path) {
  const category = read(path + ".pcoCategory");
  const key = path + ".pcoSubcategory";
  if (category === "Other") return field(key, "PCO Subcategory", { required: true, placeholder: "Describe the change category" });
  return field(key, "PCO Subcategory", { type: "select", required: true, disabled: !category,
    choices: pcoCategories[category] || [], emptyLabel: category ? "Select" : "Select a category first" });
}

function categoryFields(path) {
  return field(path + ".pcoCategory", "PCO Category", { type: "select", required: true, choices: Object.keys(pcoCategories) }) +
    subcategoryField(path);
}

function validCategory({pcoCategory, pcoSubcategory}) {
  return pcoCategory === "Other" ? Boolean(clean(pcoSubcategory)) :
    Object.hasOwn(pcoCategories, pcoCategory) && pcoCategories[pcoCategory].includes(pcoSubcategory);
}

function categoryEmail(record) {
  return ["PCO Category: " + (record.pcoCategory || "Not specified"),
    "PCO Subcategory: " + (record.pcoSubcategory || "Not specified")];
}

function pcoFields(path) {
  return fields(
    field(path + ".title", "Potential change title", { required: true, wide: true }),
    field(path + ".source", "Change source", { required: true }),
    field(path + ".identified", "Date of identification", { type: "date", required: true }),
    field(path + ".scope", "Description of change / scope", { type: "textarea", required: true, wide: true }),
    field("", "Approver to estimate", { value: pmRole, readonly: true }),
    field(path + ".basis", "Pricing basis", { type: "select", choices: ["Lump Sum", "T&M", "Unit Price"], required: true }),
    field(path + ".cost", "Preliminary cost impact (USD)", { ...currency, min: -1e12 }),
    field(path + ".days", "Preliminary schedule impact (calendar days)", { type: "number", step: 1 }),
    path === "draft" ? "" : categoryFields(path)
  );
}

function pcoDocuments(path) {
  return card("Change documents", "Attach RFIs, directives, correspondence, or other records.", field(path + ".accLink", "ACC document link", { type: "url", placeholder: "https://…" }) +
    '<hr class="divider">' + upload(path + ".files", "Choose files or drop them here"));
}

function pcoSchedule(path) {
  return card("Schedule activity", "", field(path + ".activity", "Linked schedule activity ID"));
}

function pcoReview(record, internal = true) {
  return details([["Title", record.title], ["Change source", record.source], ["Date identified", record.identified], ["Scope", record.scope],
    ["Approver to estimate", pmRole], ["Pricing basis", record.basis], ["Preliminary cost impact", clean(record.cost) ? dollars(record.cost) : "Pending"],
    ...(internal ? [["PCO Category", record.pcoCategory], ["PCO Subcategory", record.pcoSubcategory]] : []),
    ["Schedule impact", record.days], ["Schedule activity", record.activity || "Not linked"],
    ["Documents", (record.files || []).map(file => file.name).join(", ") || (record.accLink ? "ACC document link" : "Pending")]]);
}

function renderDraft() {
  const references = card("Contract and approval references", "", details([
    ["Preliminary approval route", routeFor(state.draft.cost)], ["Contract notice deadline", noticeDate(state.draft)], ["Entitlement and notice clauses", state.setup.clauses]
  ]));
  const category = card("PCO classification", "", '<div class="pco-category">' + categoryFields("draft") + '</div>');
  const views = ['<div class="open-change">' + columns(card("Change details", "", pcoFields("draft")), references + category) + '</div>', pcoDocuments("draft") + pcoSchedule("draft"),
    '<div class="open-change">' + columns(card("Review potential change order", "", '<div class="pco-review">' + pcoReview(state.draft) + '</div>'), references) + '</div>'];
  return heading("CO Log", "Create Potential Change Order", projectLabel()) +
    tabs(["Change details", "Documents and schedule", "Review PCO"], draftStep, "draft-tab", draftStep) + views[draftStep] +
    actions(draftStep ? button("Back", "draft-tab", { value: draftStep - 1 }) : button("Back to deviation", "deviation"),
      draftStep === 2 ? primary("Create PCO", "create-pco") : primary("Next", "next-draft"));
}

function renderOpen(record, path) {
  const revising = view === "revision";
  const references = card("Routing and alerts", "", details([
    ["Preliminary approval route", routeFor(record.cost)], ["Contract notice deadline", noticeDate(record)],
    ["Schedule activity", record.activity || "Not linked"],
    ...(revising ? [["Next revision", "PCO-" + record.id + " Rev " + nextRevision(record.pcoRevision)]] : [])
  ]));
  return heading("CO Log", (revising ? "Revise " : "") + reference(record), record.title, button("Back to CO Log", "nav", { value: "register" })) +
    '<div class="summary">' + statusBadge("Open") + "</div>" +
    '<div class="open-change">' + columns(card("Change details", "", pcoFields(path)) + pcoSchedule(path), references + pcoDocuments(path)) + '</div>' +
    actions(revising ? primary("Save new revision", "revise") : button("Save changes", "save-record"));
}

function pcoReviewCard(record, path, internal = true) {
  const files = record.files || [];
  const attachments = files.length ? '<ul class="files">' + files.map((file, index) =>
    "<li>" + button(file.name, "download", { className: "text compact", value: path + ".files:" + index }) + "</li>").join("") + "</ul>" : "";
  return card("Potential change order", "", '<div class="pco-review">' + pcoReview(record, internal) + '</div>' + attachments);
}

function renderPCOApproval(record, path) {
  const email = clean(state.setup.pmEmail);
  const recipient = /^[^@\s,;]+@[^@\s,;]+$/.test(email) ? email : "";
  const subject = ("Approval to estimate requested | Job " + state.setup.job + " | " + reference(record) + " - " + record.title).replace(/[\r\n]+/g, " ");
  const body = [
    "Please review " + reference(record) + " and confirm whether we can proceed to estimating.",
    "", "Job " + state.setup.job + " | " + record.title,
    "Source: " + record.source + " (identified " + record.identified + ")",
    ...categoryEmail(record),
    "Scope: " + record.scope,
    "Pricing basis: " + record.basis,
    "Preliminary cost impact: " + (clean(record.cost) ? dollars(record.cost) : "Pending"),
    "Schedule impact: " + (clean(record.days) ? record.days + " calendar days" : "Pending"),
    "Schedule activity: " + (record.activity || "Pending"),
    ...(record.accLink ? ["Change documents: " + record.accLink] : []),
    "", "Please reply with your approval or any changes needed."
  ].join("\r\n");
  const mailto = "mailto:" + encodeURIComponent(recipient).replace("%40", "@") +
    "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
  return heading("My Work", "Review PCO for Estimating", reference(record) + " · " + record.title, button("Back to My Work", "nav", { value: "work" })) +
    '<div class="open-change">' + columns(pcoReviewCard(record, path),
      card("Project Manager decision", "",
        '<p class="small">' + (recipient ? "Request approval from " + escapeHTML(recipient) : "Enter the PM’s email in Setup or in the draft.") + '</p>' +
        '<div class="pm-actions"><a class="button primary" href="' + escapeHTML(mailto) + '">Email PM for approval to estimate</a>' +
        button("Record PM approval received", "approve-pco") + '</div>')) + '</div>';
}

function pendingNotice(record) {
  return state.tasks.find(item => item.id === record.id + "-notice" && !item.done);
}

function renderCustomerNotice(record, path) {
  const setup = state.setup;
  const contact = clean(setup.contact);
  const recipient = /^[^@\s,;<>]+@[^@\s,;<>]+$/.test(contact) ? contact : "";
  const subject = ("Notice of potential change | " + reference(record) + " | " + record.title).replace(/[\r\n]+/g, " ");
  const body = [
    "Hello,", "",
    "We identified a potential change on " + record.identified + " for " +
      (clean(setup.contractNumber) ? "contract " + setup.contractNumber : "job " + setup.job) + ".",
    "", record.title, record.scope, "",
    "Please confirm receipt of this notice and let us know if you need additional information."
  ].join("\r\n");
  const mailto = "mailto:" + encodeURIComponent(recipient).replace("%40", "@") +
    "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
  const notice = card("Customer notice", "",
    '<div class="fields">' + details([["Customer", setup.customer], ["Point of contact", contact]]) +
    details([["Notice deadline", pendingNotice(record)?.due || noticeDate(record)], ["Notice clauses", setup.clauses]]) + "</div>" +
    (setup.notice?.length ? button("Download notice template", "download", { className: "text compact", value: "setup.notice:0" }) : "") +
    '<p class="hint">' + (recipient ? "" : "Enter the recipient in the email draft. ") +
    "If notice is required, send it before recording it as sent.</p>" +
    '<div class="pm-actions"><a class="button primary" href="' + escapeHTML(mailto) + '">Draft customer email</a>' +
    button("Record notice sent", "record-notice") + "</div>" +
    actions(button("Notice not required", "skip-notice", { className: "text compact" })));
  return heading("My Work", "Review and Send Customer Notice", reference(record) + " · " + record.title,
    button("Back to My Work", "nav", { value: "work" })) +
    '<div class="open-change">' + columns(pcoReviewCard(record, path, false), notice) + '</div>';
}

const numeric = { type: "number" };
const textColumn = { type: "text" };
const laborRateHours = { stRate: "st", otRate: "ot" };
const laborColumns = rowColumns([
  ["name", "Labor classification", textColumn], ["diem", "Per diem ($)", currency],
  ["st", "ST hours", numeric], ["stRate", "Contract ST Rate ($)", currency], ["ot", "OT hours", numeric], ["otRate", "Contract OT Rate ($)", currency]
]);
const equipmentUnits = ["Hour", "Week", "Month"];
const equipmentPricingFields = ["st", "stRate", "ot", "otRate", "tax"];
const equipmentColumns = rowColumns([
  ["name", "Equipment description", textColumn],
  ["unit", "Unit", { type: "select", choices: equipmentUnits, emptyLabel: "Select unit first" }], ["st", "ST units", numeric],
  ["stRate", "ST rate ($)", currency], ["ot", "OT units", numeric], ["otRate", "OT rate ($)", currency],
  ["tax", "Tax / markup", { type: "select", choices: ["None", "Equipment use tax", "Sales tax", "Sales tax + equipment use tax"] }]
]);
const pricingGroups = {
  direct: ["Direct labor", laborColumns],
  indirect: ["Indirect labor", laborColumns],
  owned: ["Company-owned equipment", equipmentColumns.filter(column => column.key !== "tax")],
  motor: ["Third-party motorized equipment", equipmentColumns],
  other: ["Third-party non-motorized equipment", equipmentColumns],
  materials: ["Materials", rowColumns([
    ["type", "Material type", { type: "select", choices: ["Direct", "Indirect"] }],
    ["name", "Description", textColumn], ["qty", "Quantity", numeric], ["rate", "Rate ($)", currency],
    ["tax", "Tax / markup", { type: "select", choices: ["None", "Sales tax", "Material markup", "Sales tax + material markup"] }]
  ])],
  vendors: ["Fabricators and subcontracts", rowColumns([
    ["type", "Category", { type: "select", choices: ["Fabricator", "Subcontract"] }],
    ["name", "Vendor / scope", textColumn], ["quote", "Quote reference", textColumn], ["price", "Quoted amount ($)", currency]
  ])]
};

function lineCost(group, row, setup = state.setup) {
  return TacoModel.lineCost(group, row, setup);
}

function estimateBreakdown(record) {
  return Object.entries(pricingGroups).flatMap(([group, [scope]]) => {
    const pricedRows = (record.pricing?.[group] || []).filter(row =>
      clean(row.price) !== "" || clean(row.diem) !== "" ||
      [["qty", "rate"], ["st", "stRate"], ["ot", "otRate"]].some(pair => pair.every(key => clean(row[key]) !== "")));
    if (!pricedRows.length) return [];
    return [{ scope, requested: round(pricedRows.reduce((total, row) => total + lineCost(group, row, record.approvedRates), 0)) }];
  });
}

const estimateTotal = record => round((record.estimatedBudget ?? estimateBreakdown(record))
  .reduce((total, row) => total + row.requested, 0));

function changeOrderValue(record) {
  if (record.status === "Record" && !record.pmApproved && record.budget?.length &&
      record.budget.every(row => clean(row.established))) return round(established(record));
  return clean(record.customerValue) ? record.customerValue : estimateTotal(record);
}

function defaultCustomerValue(record) {
  record.customerValue = changeOrderValue(record);
  const choices = eligibleApprovers(record.customerValue);
  if (!choices.includes(record.doaApprover)) record.doaApprover = choices[0] || "";
}

function reviewRows(rows, columns, group, rates) {
  if (!rows.length) return '<p class="small">No entries yet.</p>';
  return table(["Row", ...columns.map(c => c.label), ...(group ? ["Amount ($)"] : [])],
    rows.map((row, i) => [String(i + 1), ...columns.map(c =>
      escapeHTML((c.type === "currency" ? currencyDisplay(row[c.key]) : clean(row[c.key])) || "—")),
      ...(group ? [dollars(lineCost(group, row, rates))] : [])]),
    group ? totalRow("Subtotal", rows.reduce((sum, row) => sum + lineCost(group, row, rates), 0), columns.length + 1) : "");
}

const materialSection = row => row.type === "Indirect" ? "Indirect" : "Direct";
const taxGroups = ["motor", "other", "materials"];
function needsTaxSelection(group, row) {
  if (!taxGroups.includes(group)) return false;
  // A blank material row already has a Direct or Indirect type.
  return pricingGroups[group][1].some(({ key }) => key !== "type" && key !== "tax" && clean(row[key]) !== "");
}

function pricingCard(group, path) {
  const [label, columns] = pricingGroups[group];
  const title = group === "vendors" ? "Subcontractors" : label;
  const rowsPath = path + ".pricing." + group;
  if (group === "materials") {
    const fields = columns.filter(column => column.key !== "type");
    return ["Direct", "Indirect"].map(materialType => {
      const heading = materialType + " Materials";
      if (lockedEstimateSection(rowsPath)) {
        const rows = (read(rowsPath) || []).filter(row => materialSection(row) === materialType);
        return card(heading, "Pricing locked after PM approval.", reviewRows(rows, fields, group, read(path).approvedRates));
      }
      return card(heading, "", editTable(rowsPath, fields, { calculate: row => lineCost(group, row), group, materialType }));
    }).join("");
  }
  if (lockedEstimateSection(rowsPath)) return card(title, "Pricing locked after PM approval.", reviewRows(read(rowsPath) || [], columns, group, read(path).approvedRates));
  return card(title, "", editTable(rowsPath, columns, { calculate: row => lineCost(group, row), group }));
}

const scheduleColumns = rowColumns([
  ["name", "New Work", textColumn], ["activity", "Schedule Activity", textColumn],
  ["extension", "Activity Extension", { ...numeric, step: 1, required: true }],
  ["project", "Project Extension", { ...numeric, step: 1 }]
]);
function legacySchedule(record) {
  return clean(record.duration) || clean(record.projectExtension) ?
    [{ name: record.title, activity: record.activity || "", extension: record.duration, project: record.projectExtension }] : [];
}
function scheduleRows(record) {
  return record.schedule?.rows ?? legacySchedule(record);
}
function scheduleSummary(record) {
  return scheduleRows(record).map((row, i) => [
    "Row " + (i + 1), row.name, row.activity, "Activity extension: " + row.extension + " calendar days",
    clean(row.project) && "Project extension: " + row.project + " calendar days"
  ].filter(Boolean).join(" | ")).join("\r\n");
}

function missingBudgetRequirements(record, breakdown) {
  const missing = [];
  for (const group of ["direct", "indirect"]) {
    for (const [index, row] of (record.pricing?.[group] || []).entries()) {
      for (const [rate, hours] of Object.entries(laborRateHours)) {
        if (clean(row[hours]) !== "" && clean(row[rate]) === "") {
          missing.push(pricingSheets[group] + " row " + (index + 1) + " Contract " + hours.toUpperCase() + " Rate");
        }
      }
    }
  }
  for (const group of taxGroups) {
    const [title, columns] = pricingGroups[group];
    const choices = columns.find(column => column.key === "tax").choices;
    const positions = new Map();
    for (const row of record.pricing?.[group] || []) {
      const section = group === "materials" ? materialSection(row) + " Materials" : title;
      const position = (positions.get(section) || 0) + 1;
      positions.set(section, position);
      if (!needsTaxSelection(group, row)) continue;
      const label = section + " row " + position;
      if (group !== "materials" && !equipmentUnits.includes(row.unit)) missing.push(label + " Unit");
      if (!choices.includes(row.tax)) missing.push(label + " Tax / markup");
    }
  }
  if (!breakdown.length) missing.push("estimated budget");
  const rows = scheduleRows(record);
  const days = value => clean(value) !== "" && Number.isInteger(Number(value)) && Number(value) >= 0;
  if (!rows.length || rows.some(row => !days(row.extension) || (clean(row.project) && !days(row.project)))) missing.push("schedule estimate");
  if (!clean((record.estimateScope ?? record.scope))) missing.push("description of work");
  return missing;
}

function budgetRequestMessage(missing) {
  return missing.length ? "Required before sending: " + missing.join(", ") + "." : "Ready to send to Project Controls.";
}

function estimateApprovalKey(record) {
  return JSON.stringify([state.setup.job, record.ci, record.fcn, record.estimateScope ?? record.scope,
    record.duration, record.pricing, estimateBreakdown(record), supportingFiles(record).map(file => [file.name, file.uploadId]),
    ...(clean(record.projectExtension) ? [record.projectExtension] : []),
    ...(JSON.stringify(scheduleRows(record)) === JSON.stringify(legacySchedule(record)) ? [] : [scheduleRows(record)])]);
}

const revisionReasons = ["Estimate correction", "Additional scope", "Customer request", "Negotiated price or schedule", "Rejected CO or resubmission", "Other"];
const signedAmount = value => (value > 0 ? "+" : "") + dollars(value);
function budgetAdjustment(record) {
  const revision = record.revision;
  if (revision?.baseline == null) return null;
  const requested = estimateTotal(record);
  // A scope or schedule change alone must not reduce a higher confirmed budget.
  if (requested === revision.previous && revision.baseline > requested) return 0;
  return round(requested - revision.baseline);
}
const revisionRates = () => Object.fromEntries(["localTax", "stateTax", "equipmentTax", "materialMarkup", "fabricatorMarkup", "subcontractMarkup"]
  .map(key => [key, num(state.setup[key])]));

function canRevise(record) {
  const client = TacoModel.client(state, record);
  const eligible = record.co ? record.controlsApproval && ["Estimate", "Budget", "Record", "Submit"].includes(record.status)
    : record.status === "Open";
  return Boolean(eligible && !record.voided && !customerApproved(record) &&
    (!client.sentDate || record.renegotiating) && !record.customerDate && !record.customerEvidence &&
    (!client.status || client.status === notSubmitted));
}

function revisionFacts(record) {
  const rev = record.revision;
  if (!rev) return [];
  const delta = budgetAdjustment(record);
  return [["Reason", rev.reason], ["Description of changes", rev.description],
    ["Previous estimate · Rev " + rev.from, dollars(rev.previous)], ["Revised estimate", dollars(estimateTotal(record))],
    ["Change in estimate", signedAmount(round(estimateTotal(record) - rev.previous))],
    ["Established budget before revision", rev.baseline == null ? "Not yet established" : dollars(rev.baseline)],
    ["Budget adjustment", delta == null ? "Establish the revised total" : delta === 0 ? "None ($0.00)" : signedAmount(delta)]];
}

function controlsRequest(record) {
  if (!record.revision) return "Request a new phase code and budget for the full estimate.";
  const delta = budgetAdjustment(record);
  const request = delta == null ? "Replace any earlier request and establish the revised total once." :
    delta === 0 ? "No budget adjustment is needed." :
    "Adjust the existing budget by " + signedAmount(delta) + " to " + dollars(estimateTotal(record)) + ".";
  return request + " Acknowledge this revision and confirm any applicable schedule updates.";
}

function renderRevisionHistory(record) {
  const versions = [record, ...(record.revisions || []).slice().reverse()];
  const current = record.voided ? rejected : !record.controlsApproval ? "Awaiting PM approval" : record.status === "Estimate" ? "PM approved" :
    record.status === "Budget" ? "Awaiting Project Controls" : "Project Controls confirmed";
  const history = table(["Revision", "Estimate", "Budget adjustment", "PM approval", "Status"],
    versions.map((item, i) => [
      escapeHTML(reference(item)), dollars(estimateTotal(item)), budgetAdjustment(item) == null ? "—" : signedAmount(budgetAdjustment(item)),
      escapeHTML(item.controlsApproval?.date || "Pending"), i === 0 ? current : i === 1 && !record.controlsApproval ? "Last approved" : "Superseded"
    ]));
  const archive = versions.map(item =>
    '<details class="card"><summary class="card-head">' + escapeHTML(reference(item)) + ' · Read-only</summary><div class="card-body">' +
    details([["Phase codes", phaseCodes(item) || "Not yet assigned"],
      ["Established budget", item.budgetConfirmed ? dollars(established(item)) : "Unconfirmed"],
      ["Project Controls acknowledgment", item.controlsDate || "Not recorded"]]) +
    estimateSummary(item, item.estimatedBudget) + estimateDetails(item) + '</div></details>').join("");
  return heading("CO Log", "Revision History", changeNumber(record) + " · " + record.title,
    button("Back to CO Log", "nav", { value: "register" })) +
    card("Revisions", "Read-only", history) + archive;
}

function renderRevision(record) {
  const start = card("Create Rev " + nextRevision(record.coRevision), "The current estimate will be retained as a read-only version.",
    fields(field("", "Revision reason", { name: "revisionReason", type: "select", choices: revisionReasons, required: true, wide: true }),
      field("", "Description of changes", { name: "revisionDescription", type: "textarea", required: true, wide: true })) +
    actions(primary("Create revision", "create-revision")));
  return heading("CO Log", "Revise " + reference(record), record.title, button("Back to CO Log", "nav", { value: "register" })) +
    '<div class="open-change">' + columns(estimateSummary(record, record.estimatedBudget), start) + '</div>';
}

function createRevision(record) {
  if (view !== "revision" || !record.co || !canRevise(record) || !validInputs()) return;
  const reason = main.querySelector('[name="revisionReason"]')?.value;
  const description = clean(main.querySelector('[name="revisionDescription"]')?.value);
  if (!revisionReasons.includes(reason) || !description) return;
  const originalTasks = state.tasks;
  const index = state.records.indexOf(record);
  const { revisions = [], history, files, estimateFiles, approvalFiles, commercialsSignature, budgetEmailDraft, ...snapshot } = record;
  snapshot.estimatedBudget ??= estimateBreakdown(record);
  snapshot.approvedRates ??= revisionRates();
  snapshot.schedule = { rows: scheduleRows(record) };
  const confirmed = record.budgetConfirmed && (!record.revision || record.scheduleConfirmed) && record.budget?.length &&
    record.budget.every(row => clean(row.code) && clean(row.established));
  const baseline = confirmed ? round(established(record)) : record.revision?.baseline ?? null;
  const budget = confirmed ? record.budget.map(({ code, scope, established }) => ({ code, scope, established })) : record.revision?.budget;
  const revision = { from: record.coRevision, reason, description, previous: estimateTotal(record), baseline, budget };
  const next = { ...record, revision, revisions: [...revisions, structuredClone(snapshot)], history: [...history],
    coRevision: nextRevision(record.coRevision), status: "Estimate", budgetConfirmed: false, pmPackage: false };
  for (const key of ["controlsApproval", "approvedRates", "estimatedBudget", "budgetEmailDraft", "handoffDate", "controlsDate",
    "scheduleConfirmed", "customerValue", "approvalRoute", "pmApproved", "doaApprover", "doaApprovalRequired",
    "commercialsReviewRequired", "internalDate", "internalEvidence", "commercialsSignatureDate", "commercialsSignature",
    "approvalFiles", "paymentCommitment", "pmRelease"]) delete next[key];
  if (record.clientLog) {
    next.clientLog = { ...record.clientLog };
    delete next.clientLog.testEstimate;
  }
  // Retire the old workflow tasks without losing their history or reusing their IDs.
  const keys = [budgetApprovalTask, controlsHandoffTask, phaseCodeTask, "schedule", "estimate", doaTask, "customer"];
  state.tasks = state.tasks.map(item => item.record === record.id && keys.includes(workflowTaskKey(item))
    ? { ...item, id: item.id + "-rev-" + revision.from, label: item.label + " · Rev " + revision.from, superseded: !item.done, done: true } : item);
  state.records[index] = next;
  queueBudgetApproval(next);
  log(next, "Created from Rev " + revision.from + ". " + reason + " — " + description, "Revision");
  if (!persist("Created " + reference(next) + " for PM review.")) {
    state.records[index] = record;
    state.tasks = originalTasks;
    return;
  }
  openRecord(next.id);
}

function handoffCard(record, missing, review) {
  const approved = !missing.length && record.controlsApproval?.key === estimateApprovalKey(record);
  const disabled = Boolean(missing.length);
  const email = clean(state.setup.pmEmail);
  const message = disabled ? budgetRequestMessage(missing) : approved ? "Ready to send to Project Controls." : "Record PM approval on the Review tab before submission.";
  if (review) return reviewCard("PM approval to submit to Project Controls",
    approved ? "Approval recorded on " + record.controlsApproval.date : email ? "Request approval from " + email : "Enter the PM’s email in Setup or in the draft.",
    approved ? "Approved for " + dollars(estimateTotal(record)) :
      (disabled ? '<p class="hint">' + escapeHTML(message) + '</p>' : '') +
      '<p class="hint" id="review-scroll-hint">Read the full estimate and scroll to the bottom of this sheet before emailing the PM for approval.</p>' +
      '<div class="pm-actions">' + primary("Email PM for approval", "email-controls-approval", { disabled: true }) +
      button("Record PM approval received", "approve-controls", { disabled }) + "</div>");
  return card("Project Controls handoff", controlsRequest(record),
      '<p id="budget-request-status" class="hint" role="status">' + escapeHTML(message) + "</p>" +
      '<div class="pm-actions">' + primary("Email Project Controls", "email-budget", { disabled: !approved }) +
      button("Record handoff sent", "request-budget", { disabled: !approved }) + "</div>");
}

function reviewCard(title, subtitle, body) {
  return '<details class="card" open><summary class="card-head">' + escapeHTML(title) +
    (subtitle ? "<p>" + escapeHTML(subtitle) + "</p>" : "") +
    '</summary><div class="card-body">' + body + '</div></details>';
}

function readOnlyOverview(record, compact = false) {
  const model = state.setup;
  const overview = '<div class="review-overview' + (compact ? ' compact' : '') + '">' + details([
    ...(compact ? [] : [["Customer", model.customer], ["Customer contract number", model.contractNumber],
      ["Customer work order", model.workOrder], ["Customer purchase order", model.purchaseOrder]]),
    ["Primoris Job Number", model.job], ["Customer CO Number", record.customerNumber], ["Primoris CO Number", reference(record)],
    ["Pricing basis", record.basis], ["PM approved advancement", record.advanceDate], ["Status", record.status],
    ["Description of work", record.estimateScope ?? record.scope]
  ]) + '</div>';
  return overview;
}

function estimateLineItems(record) {
  return Object.entries(pricingGroups).map(([group, [label, columns]]) =>
    reviewCard(group === "vendors" ? "Subcontractors" : label, "", reviewRows(record.pricing?.[group] || [], columns, group, record.approvedRates))).join("");
}

function estimateDetails(record) {
  const overview = readOnlyOverview(record);
  return '<details class="card" open><summary class="card-head">Estimate details (read-only)</summary><div class="card-body">' +
    reviewCard("Overview", "", overview) + estimateLineItems(record) +
    reviewCard("Schedule", "Extensions in calendar days", reviewRows(scheduleRows(record), scheduleColumns)) + '</div></details>';
}

function totalProjectExtension(record) {
  const extensions = scheduleRows(record).filter(row => clean(row.project) !== "");
  const days = extensions.reduce((sum, row) => sum + num(row.project), 0);
  return extensions.length ? days + (days === 1 ? " calendar day" : " calendar days") : "—";
}

function estimateTotals(record, breakdown = record.estimatedBudget ?? estimateBreakdown(record)) {
  return table(["Cost category", "Estimated cost ($)"],
    breakdown.map(row => [escapeHTML(row.scope), dollars(row.requested)]), totalRow("Estimate total", estimateTotal(record), 1) +
    '<tr><td>Total project extension</td><td class="money">' + totalProjectExtension(record) + '</td></tr>');
}

function estimateSummary(record, breakdown, panel = card) {
  return panel("Estimate summary", "", estimateTotals(record, breakdown) +
      (record.revision ? '<hr class="divider">' + details(revisionFacts(record)) : ""));
}

function estimateDecision(record, review) {
  const breakdown = record.estimatedBudget ?? estimateBreakdown(record);
  const summary = estimateSummary(record, breakdown, review ? reviewCard : card);
  const handoff = record.status === "Estimate" ? handoffCard(record, missingBudgetRequirements(record, breakdown), review) :
    review ? reviewCard("PM approval to submit to Project Controls", "Read-only",
      details([["Approval date", record.controlsApproval?.date || "Not recorded"]])) :
    card("Project Controls handoff", "Read-only", details([["Request", controlsRequest(record)],
      ["Handoff date", record.handoffDate || record.history.find(entry => entry.text.startsWith("Phase code and budget requested"))?.date || "Not recorded"]]));
  return '<div class="split review-approval">' + summary + handoff + '</div>' + (review ? estimateDetails(record) : "");
}

function renderEstimate(record, path) {
  const historical = record.status !== "Estimate";
  if (!historical) record.schedule ??= { rows: legacySchedule(record) };
  const model = state.setup;
  const pages = [
    historical ? card("Overview", "Read-only", readOnlyOverview(record, true)) :
    '<div class="open-change">' + columns(card("Change order record", "", fields(
      field("", "Customer", { value: model.customer, readonly: true }), field("", "Customer contract number", { value: model.contractNumber, readonly: true }),
      field("", "Customer work order", { value: model.workOrder, readonly: true }), field("", "Customer purchase order", { value: model.purchaseOrder, readonly: true }),
      field("", "Primoris Job Number", { value: model.job, readonly: true, wide: true }),
      field(path + ".estimateScope", "Description of work", { value: record.estimateScope ?? record.scope, type: "textarea", wide: true, required: true, readonly: Boolean(record.controlsApproval) })
    )), card("Approval and CO log", "", details([["Pricing basis", record.basis], ["PM approved advancement", record.advanceDate], ["Status", record.status]]) +
      '<div style="margin-top:16px">' + field("", "Primoris CO Number", { value: reference(record), readonly: true }) + '</div>')) + '</div>',
    (!historical && record.basis === "T&M" ? banner("Timekeeping import requires a connection. Enter verified PCO-tagged hours here.") : "") + pricingCard("direct", path),
    pricingCard("indirect", path),
    pricingCard("owned", path) + pricingCard("motor", path) + pricingCard("other", path),
    pricingCard("materials", path),
    pricingCard("vendors", path),
    historical || record.controlsApproval ? card("Schedule", "Schedule locked after PM approval. Extensions in calendar days.", reviewRows(scheduleRows(record), scheduleColumns)) :
      card("Schedule", "Enter extensions in calendar days.", editTable(path + ".schedule.rows", scheduleColumns, { group: "schedule" })),
    estimateTab === 7 ? estimateDecision(record, true) : "",
    estimateTab === 8 ? estimateDecision(record, false) : ""
  ];
  return tabs(estimateTabs, estimateTab, "estimate-tab") + pages[estimateTab];
}

let phaseView = null;
const currentEstimateSheet = record => record.status === "Estimate" || phaseView === 0 ? estimateTabs[estimateTab] : "";
const stageTitles = {
  Estimate: "Change Order Estimate", Budget: "Establish the Change Order Budget",
  Record: "Review Change Order Request", Submit: "Submit for Customer Approval",
  Monitor: "Monitor Change Order Work", Close: "Close the Change Order", Closed: "Change Order Closed"
};
const established = record => (record.budget || []).reduce((total, row) => total + num(row.established), 0);
const phaseCodes = record => (record.budget || []).map(row => row.code).filter(Boolean).join(", ");

function budgetEmailDraft(record, requested, forPM = false) {
  const request = record.revision ? "CO revision acknowledgment and schedule review" : "Phase code, budget and schedule update request";
  return {
    subject: (forPM ? "Approval to submit to Project Controls" : request) + " | Job " + state.setup.job + " | " + reference(record),
    body: [
      forPM ? "Hello," : "Project Controls,",
      "",
      forPM ? "Please reply to confirm approval to submit this estimate to Project Controls for a phase code and budget." :
      record.revision ? controlsRequest(record) : "Please open a phase code for the change below, establish the requested budget, and confirm the assigned code and budget.",
      ...(forPM || record.revision ? [] : ["", "Please also update the project schedule based on the PM-approved estimate below. Add the new work, adjust the listed activities by the indicated calendar days, and reflect any project extension in the completion date."]),
      "",
      "Project: " + state.setup.projectTitle + " (Job " + state.setup.job + ")",
      "Change: " + reference(record) + " — " + record.title,
      ...categoryEmail(record),
      ...(record.revision ? ["Replaces Rev " + record.revision.from, "Phase codes: " + (phaseCodes(record) || "Pending"),
        ...revisionFacts(record).map(([label, value]) => label + ": " + value)] : ["Estimated budget: " + dollars(requested)]),
      ...(forPM ? estimateBreakdown(record).map(row => row.scope + ": " + dollars(row.requested)) : []),
      "Schedule estimate:", scheduleSummary(record),
      "",
      "Scope of work:",
      (record.estimateScope ?? record.scope),
      "",
      "Supporting documents:",
      ...supportingFiles(record).map(file => "- " + file.name),
      "",
      "Thank you."
    ].join("\r\n")
  };
}

function emailDraft(draft, address) {
  const email = clean(address);
  const recipient = /^[^@\s,;]+@[^@\s,;]+$/.test(email) ? email : "";
  return "mailto:" + encodeURIComponent(recipient).replace("%40", "@") +
    "?subject=" + encodeURIComponent(draft.subject.replace(/[\r\n]+/g, " ")) + "&body=" + encodeURIComponent(draft.body);
}

function packageEmail(record, additional) {
  const role = additional ? record.doaApprover : pmRole;
  return emailDraft({
    subject: "Customer package approval | " + reference(record) + " | " + record.title,
    body: [
      role + ",", "", "Please review the priced change and customer package before we issue it to the customer.",
      "Please reply with your approval or any changes needed.", "",
      "Project: " + state.setup.projectTitle + " (Job " + state.setup.job + ")",
      "Change: " + reference(record) + " — " + record.title,
      "Change order value: " + dollars(record.customerValue),
      ...(additional ? ["PM approved on " + record.pmApproved] : []),
      ...categoryEmail(record), "Phase codes: " + phaseCodes(record),
      "Scope of work: " + (record.estimateScope ?? record.scope),
      "Schedule: " + (scheduleSummary(record) || "No schedule changes listed"),
      ...(record.accLink ? ["Change documents: " + record.accLink] : []),
      ...supportingFiles(record).map(file => "- " + file.name)
    ].join("\r\n")
  }, additional ? "" : state.setup.pmEmail);
}

function budgetStage(record, path) {
  const delta = budgetAdjustment(record);
  const unchanged = delta === 0;
  const phaseCodeAction = actions(primary("Enter Phase Code", "record-co"));
  const budget = card("Phase-code budget", record.revision ? controlsRequest(record) : "",
    table(["Phase code", "Budget item", delta == null ? "Requested ($)" : "Prior budget ($)", ...(record.revision ? ["Established ($)"] : [])],
    (record.budget || []).map((row, index) => [
      control(path + ".budget." + index + ".code", "Assigned phase code " + (index + 1), { required: true, readonly: delta != null }),
      escapeHTML(row.scope), dollars(delta == null ? row.requested : row.priorBudget),
      ...(record.revision ? [control(path + ".budget." + index + ".established", "Established budget " + (index + 1),
        { ...currency, required: true, readonly: unchanged })] : [])
    ])) +
    (record.revision ? '<hr class="divider">' + details([["Schedule", scheduleSummary(record)]]) : phaseCodeAction));
  const confirmation = record.revision ? card("Project Controls confirmation", "",
    check(path + ".budgetConfirmed", "Project Controls acknowledged Rev " + record.coRevision +
      (unchanged ? " with no budget adjustment" : " and confirmed the revised budget")) +
    check(path + ".scheduleConfirmed", "Project Controls confirmed applicable schedule updates or no update was needed") +
    phaseCodeAction) : "";
  return '<div class="open-change">' + columns(budget + confirmation, estimateSummary(record, record.estimatedBudget)) + '</div>';
}

const previewTypes = new Map([["pdf", "application/pdf"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"],
  ["png", "image/png"], ["webp", "image/webp"], ["txt", "text/plain"]]);
const previewType = file => previewTypes.get(file.name.split(".").pop().toLowerCase());

function recordDocuments(record, path) {
  const items = ["files", "estimateFiles"].flatMap(key => (record[key] || []).map((file, index) => {
    const value = path + "." + key + ":" + index;
    return button(file.name, "download", { className: "text compact", value }) +
      (previewType(file) ? button("View", "view-document", { className: "compact", value, aria: "View " + file.name }) : "");
  }));
  if (/^https?:\/\//i.test(clean(record.accLink))) {
    items.push('<a href="' + escapeHTML(record.accLink) + '" target="_blank" rel="noopener noreferrer">ACC document link</a>');
  }
  return items.length ? '<ul class="files">' + items.map(item => "<li>" + item + "</li>").join("") + '</ul>' :
    '<p class="small">No supporting documents.</p>';
}

function requestCostSummary(record, costs) {
  const labor = [...(record.pricing?.direct || []), ...(record.pricing?.indirect || [])];
  const perDiem = round(labor.reduce((sum, row) => sum + num(row.diem), 0));
  const breakdown = [
    ["Labor cost", round(num(costs.directLabor) + num(costs.indirectLabor) - perDiem)],
    ["Per diem cost", perDiem],
    ["Equipment cost", num(costs.equipment)],
    ["Material cost", round(num(costs.directMaterials) + num(costs.indirectMaterials))],
    ["Fabrication cost", num(costs.fabrication)],
    ["Subcontract cost", num(costs.subcontracts)]
  ];
  return table(["Cost category", "Amount (USD)"],
    breakdown.map(([label, value]) => [label, value ? dollars(value) : "—"]),
    totalRow("Total billable cost", estimateTotal(record), 1));
}

function requestDetails(record, path, readOnly) {
  const setup = state.setup;
  const sent = record.resubmittedDate || TacoModel.client(state, record).sentDate;
  const costs = estimateComponents(record);
  const hours = round(num(costs.directHours) + num(costs.indirectHours));
  const header = details([
    ["Client", setup.customer], ["Primoris Job #", setup.job], ["Primoris Change Order #", reference(record)],
    ["Client contract #", setup.contractNumber], ["Work order #", setup.workOrder], ["Client PO #", setup.purchaseOrder],
    ["Primoris Contract Item", record.ci || "—"], ["Assigned phase codes", phaseCodes(record)], ["Submittal date", formatWorkDate(sent)]
  ], "budget-summary");
  return card("Change Order Form", "", '<div class="request-review stack">' + header +
    field(path + ".customerNumber", "Customer change number", { readonly: readOnly || customerLinkLocked(record) }) +
    details([["Description of work", record.estimateScope ?? record.scope]]) +
    field("", "Total man-hours", { value: hours.toLocaleString("en-US", { minimumFractionDigits: 2 }), readonly: true }) +
    requestCostSummary(record, costs) +
    field("", "Total Project Extension", { value: totalProjectExtension(record), readonly: true }) +
    (record.revision ? '<details open><summary>Revision changes</summary>' + details(revisionFacts(record), "budget-summary") + '</details>' : "") +
    '<section><h2>Supporting documents</h2>' + recordDocuments(record, path) + '</section></div>');
}

function recordStage(record, path) {
  const form = state.setup.customerForm?.[0];
  const readOnly = record.status !== "Record";
  const approvals = readOnly ? details([["Approval route", record.approvalRoute], ["PM approval", record.pmApproved],
    ...(needsAdditionalApproval(record) ? [["Additional DOA approval", record.internalDate]] : [])]) :
    '<div id="package-approvals">' + packageApprovals(record, path) + '</div>';
  return '<div class="open-change">' + columns(requestDetails(record, path, readOnly),
  card("Customer package", "", details([["CO summary sheet", reference(record)],
    ["Customer form", form?.name || "Set up a form if the contract requires one"]]) +
    '<div class="actions start">' + button("Download CO summary", "summary") +
      button("Get customer form", "download", { value: "setup.customerForm:0", disabled: !form }) + '</div>' +
    '<hr class="divider">' + approvals)) +
    '<dialog id="response-dialog" aria-labelledby="response-title"></dialog></div>';
}

function needsAdditionalApproval(record) {
  return Math.abs(num(record.customerValue)) > pmLimit || record.doaApprovalRequired || record.approvalRoute?.includes("DOA Level");
}

function linkedChanges(record) {
  const shared = TacoModel.shared(state, record);
  return shared ? state.records.filter(item => TacoModel.shared(state, item) === shared) : [record];
}

function customerApproved(record) {
  const client = TacoModel.client(state, record);
  return Boolean(client.approvalDate || clientStatuses.slice(0, 2).includes(client.status) ||
    (record.customerDate && record.customerEvidence === "Signed change order"));
}

function customerLinkLocked(record) {
  return Boolean(record.voided || record.renegotiating ||
    (record.customerNumber && (customerApproved(record) || TacoModel.client(state, record).sentDate)));
}

function customerDisposition(record, status) {
  const linked = linkedChanges(record);
  const final = status === rejected;
  if (linked.some(item => !item.co || item.voided || customerApproved(item) ||
      ["Monitor", "Close", "Closed"].includes(item.status))) {
    notify("Only open, unapproved COs can be held or voided. Check all linked COs.", true);
    return false;
  }
  if (!final && linked.some(item => item.status !== "Submit")) {
    notify("All linked COs must be at Submit to record a customer rejection.", true);
    return false;
  }
  const numbers = linked.map(reference).join(", ");
  if (final && !confirm("Permanently close " + numbers + " as REJ / VOID? This cannot be undone.")) return false;
  if (!final && linked.length > 1 && !confirm("Hold " + numbers + " for renegotiation?")) return false;
  const client = TacoModel.shared(state, record) || (record.clientLog ??= {});
  client.status = status;
  for (const item of linked) {
    if (final) {
      closeRejected(item);
      continue;
    }
    item.renegotiating = true;
    item.paymentCommitment = item.pmRelease = false;
    delete item.customerDate;
    delete item.customerEvidence;
    log(item, "Customer rejected the package. Held for renegotiation (NOT SUBMITTED).", "Submit");
    queueCustomerTask(item, "Renegotiate and resubmit to the Customer");
  }
  return true;
}

function closeRejected(record) {
  record.status = "Closed";
  record.voided = true;
  record.closedDate = today();
  delete record.renegotiating;
  for (const item of state.tasks) {
    if (item.record === record.id && !item.done) Object.assign(item, { done: true, notRequired: true });
  }
  task(record, "reconcile", "Reconcile budget and schedule for REJ / VOID", "Project Controls");
  log(record, "REJ / VOID. Closed permanently. Project Controls reconciliation requested.", "Submit");
}

function saveClientStatus(record, status) {
  const client = TacoModel.shared(state, record) || (record.clientLog ??= {});
  if ((client.status || "") === status && (status !== rejected || record.voided)) return true;
  if (record.voided) return false;
  if (customerApproved(record) && !clientStatuses.slice(0, 2).includes(status) && !(client.approvalDate && !status)) {
    notify("A customer-approved CO cannot be reopened.", true);
    return false;
  }
  if (status === rejected || (status === notSubmitted && (client.sentDate || client.status === clientStatuses[2]))) {
    return customerDisposition(record, status);
  }
  if (record.renegotiating) {
    notify("Record resubmission on the Submit tab first.", true);
    return false;
  }
  const pending = status && status !== notSubmitted && pendingCustomerApproval(record);
  if (pending) {
    notify(pending, true);
    return false;
  }
  client.status = status;
  return true;
}

function pendingCustomerApproval(record) {
  for (const item of linkedChanges(record)) {
    if (item.voided || TacoModel.client(state, item).status === rejected) return "This customer CO is closed.";
    if (!item.co || !["Estimate", "Budget", "Record", "Submit"].includes(item.status)) continue;
    if (!item.pmApproved) return reference(item) + " requires PM approval of the customer package.";
    if (needsAdditionalApproval(item) && (!item.internalDate || !item.internalEvidence)) {
      return reference(item) + " requires an additional DOA approval date and evidence.";
    }
    if (item.commercialsReviewRequired && (!item.commercialsSignatureDate || !item.commercialsSignature?.length)) {
      return reference(item) + " requires the Commercials VP review date and signed review.";
    }
  }
  return "";
}

function submitStage(record, path) {
  const route = record.approvalRoute || routeFor(record.customerValue ?? estimateTotal(record));
  const needsInternal = needsAdditionalApproval(record);
  const needsCommercials = Boolean(record.commercialsReviewRequired);
  const pending = pendingCustomerApproval(record);
  const sent = !record.renegotiating && (record.resubmittedDate || TacoModel.client(state, record).sentDate);
  const response = record.renegotiating
    ? banner("NOT SUBMITTED · Held for renegotiation. If scope, cost or schedule changed, use CO Log → … → Rev. Otherwise, resend the approved package and record resubmission.")
    : "";
  const disabled = Boolean(pending) || !sent;
  const recorded = needsInternal && record.internalDate && record.internalEvidence;
  return columns(card("Approval route and evidence", "", details([["Approval route", route], ["PM approval", record.pmApproved],
    ...(recorded ? [["Additional DOA approval", record.internalDate + " · " + record.internalEvidence]] : []),
    ["Customer point of contact", state.setup.contact]]) +
    '<hr class="divider">' + fields(
      ...(needsInternal && !recorded ? [
        field(path + ".internalDate", "Additional DOA approval date", { type: "date", required: true }),
        field(path + ".internalEvidence", "Additional DOA approval evidence", { type: "select", choices: ["Signature", "Eligible email to PM"], required: true })
      ] : []),
      ...(needsCommercials ? [field(path + ".commercialsSignatureDate", "Commercials VP review and signature date", { type: "date", required: true, wide: true })] : []),
      field(path + ".customerDate", "Customer authorization date", { type: "date", required: true, disabled }),
      field(path + ".customerEvidence", "Customer authorization", { type: "select", choices: ["Signed change order", "Written change directive"], required: true, disabled })
    ) + '<hr class="divider">' + upload(path + ".approvalFiles", "Attach signatures, directive, or eligible email") +
    (needsCommercials ? '<hr class="divider">' + upload(path + ".commercialsSignature", "Attach the Commercials VP's signed review", true) : "") +
    '<p class="hint">Use email for eligible high-level Primoris DOA approvals. Verbal approval does not authorize work.</p>'),
  card("Customer response and work release", "", response + '<p class="hint" id="pending-approval" role="status">' + escapeHTML(pending) + '</p>' +
    (sent ? details([[record.resubmittedDate ? "Resubmittal date" : "Submittal date", formatWorkDate(sent)]]) :
      primary(record.renegotiating ? "Record resubmission" : "Record customer routing", "record-routing", { disabled: Boolean(pending) }) +
      '<p class="hint">Record routing after sending the package to the customer.</p>') +
    (sent ? check(path + ".paymentCommitment", "Written customer payment commitment is on record") +
      check(path + ".pmRelease", "PM authorized release of the work") + actions(primary("Advance to monitor", "monitor-co")) : "") +
    ((sent || record.renegotiating) && !customerApproved(record) ? '<hr class="divider"><h2>Customer rejection</h2>' +
      actions(sent ? button("Hold for renegotiation", "hold-customer") : "", button(rejected, "void-customer")) : "")));
}

function monitorStage(record, path) {
  const rows = (record.budget || []).map((row, index) => [
    escapeHTML(row.code), dollars(row.established),
    control(path + ".budget." + index + ".allocation", "Allocation for " + row.code, currency),
    control(path + ".budget." + index + ".actual", "Actual cost for " + row.code, currency),
    control(path + ".budget." + index + ".progress", "Progress for " + row.code + " (%)", { ...numeric, max: 100, step: 1 })
  ]);
  return card("Budget allocations and charges", "Use form 500-FM-00-0006 for the budget breakdown. Enter charges posted to each phase code.", table([
    "Phase code", "Established budget", "Allocated ($)", "Actual cost ($)", "Progress (%)"
  ], rows, '<tr><td colspan="3">Actual cost to date</td><td class="money" id="actual-total">' + dollars(record.actual) + "</td><td></td></tr>") +
    actions(button("Log budget breakdown for Project Controls", "budget-breakdown"), primary("Prepare closeout", "prepare-close")));
}

const closeActions = [
  ["Project Controls", "Record completion and confirm no further charges"],
  ["Project Controls", "Update the linked schedule activity completion date"],
  ["Project Controls", "Amend the contract and status in Viewpoint"],
  ["Project Manager", "Inform the customer that change order work is complete"],
  ["Customer", "Issue notice for payment"]
];

function closeStage(record, path) {
  if (record.voided) return card(rejected, "Permanently closed. Revisions and resubmission are unavailable.",
    details([["Closed on", record.closedDate], ["Phase codes", phaseCodes(record)],
      ["Project Controls reconciliation", state.tasks.find(item => item.id === record.id + "-reconcile")?.done ? "Complete" : "Pending"]]));
  const closed = record.status === "Closed";
  return columns(card("Completion record", "", closed ? details([
    ["Work completion date", record.completed], ["Final cost", dollars(record.finalCost)], ["Closed on", record.closedDate]
  ]) : fields(field(path + ".completed", "Work completion date", { type: "date", required: true }),
    field(path + ".finalCost", "Final cost (USD)", { ...currency, required: true })) +
    check(path + ".noCharges", "Work is complete and no further charges are expected") + actions(primary("Close change order", "close-co"))),
  card("Closeout actions", "Closing the record adds these actions to My Work.", table(["Recipient / owner", "Action"], closeActions)));
}

const phaseRenderers = { Estimate: renderEstimate, Budget: budgetStage, Record: recordStage, Submit: submitStage, Monitor: monitorStage, Close: closeStage, Closed: closeStage };

let historyFilterKey = "";
let historyFilters = {};
const pricingSheets = { direct: "Direct Labor", indirect: "Indirect labor", owned: "Equipment", motor: "Equipment", other: "Equipment", materials: "Materials", vendors: "Subcontractors" };
function activityHistory(record, resultsOnly = false) {
  const sheet = currentEstimateSheet(record);
  const key = record.id + ":" + sheet;
  const overview = sheet === "Overview";
  if (historyFilterKey !== key) {
    historyFilterKey = key;
    historyFilters = {};
  }
  let number = "PCO-" + record.id;
  let revision = record.pcoRevision || "—";
  const entries = record.history.map(entry => {
    const saved = entry.text.match(/^(?:Created|Saved) ((?:P?CO)-\d+) Rev (\S+)/);
    if (saved) [number, revision] = saved.slice(1);
    if (record.co && entry.text.startsWith("PM approved the priced change and customer package")) {
      number = "CO-" + record.co;
      revision = "A";
    }
    number = entry.number ?? number;
    revision = entry.revision ?? revision;
    let source = entry.sheet;
    if (source === "Labor") source = entry.text.startsWith("Indirect labor row ") ? "Indirect labor" : "Direct Labor";
    if (source === "Review and submit" || (!source && /^(PM approved submission to Project Controls|Phase-code request prepared)/.test(entry.text))) source = "Submit";
    return { ...entry, number, revision, source: source || "General" };
  }).filter(entry => overview || !sheet || entry.source === sheet);
  if (!entries.length) return '<p class="small">No activity recorded.</p>';
  const rows = entries.reverse().filter(entry => ["date", "number", "revision", "source"].every(field =>
    !historyFilters[field] || entry[field] === historyFilters[field]) &&
    entry.text.toLowerCase().includes(clean(historyFilters.text).toLowerCase()));
  const results = rows.length ? table(["Date", "Time (UTC)", "Change Ref.", "Revision", ...(overview ? ["Tab"] : []), "Activity"], rows.map(entry =>
    [entry.date, entry.time?.slice(0, 8) || "—", entry.number, entry.revision, ...(overview ? [entry.source] : []), entry.text].map(value => escapeHTML(value)))) : '<p>No matching activity.</p>';
  if (resultsOnly) return results;
  const select = (field, label) => '<select data-history="' + field + '" aria-label="Filter by ' + label + '"><option value="">All ' + label + '</option>' +
    [...new Set(entries.map(entry => entry[field]))].map(value => '<option' + (historyFilters[field] === value ? " selected" : "") +
      '>' + escapeHTML(value) + '</option>').join("") + '</select>';
  return '<div class="history-filters">' + select("date", "dates") + select("number", "change refs.") + select("revision", "revisions") +
    (overview ? select("source", "tabs") : "") +
    '<input type="search" data-history="text" aria-label="Search activity" placeholder="Search activity" value="' +
    escapeHTML(historyFilters.text || "") + '"></div><div id="history-results">' + results + '</div>';
}

const pricingBefore = new WeakMap();
function logPricingChange(path, action, index, before) {
  const [root, id, section, group, row, key] = path.split(".");
  const schedule = section === "schedule" && group === "rows";
  const sheet = schedule ? "Schedule" : pricingSheets[group];
  if (root !== "records" || (!schedule && section !== "pricing") || !sheet) return;
  const record = state.records[id];
  const [category, columns] = schedule ? ["Schedule", scheduleColumns] : pricingGroups[group];
  const field = columns.find(column => column.key === key);
  let detail = action;
  let name = "";
  if (field) {
    const current = record[section][group][row];
    const changes = [];
    for (const column of columns) {
      const format = column.type === "currency" ? currencyDisplay : clean;
      const oldValue = format(before[column.key]);
      const newValue = format(current[column.key]);
      if (oldValue !== newValue) changes.push(column.label + " changed from " + (oldValue || "blank") + " to " + (newValue || "blank"));
    }
    if (!changes.length) return;
    detail = changes.join(", ");
    if (key !== "name" && clean(current.name)) name = " (" + clean(current.name) + ")";
  }
  const rowIndex = Number(row ?? index);
  let rowLabel = category + " row " + (rowIndex + 1);
  if (group === "materials") {
    const materials = record.pricing.materials;
    const type = materialSection(materials[rowIndex]);
    const position = materials.slice(0, rowIndex + 1).filter(item => materialSection(item) === type).length;
    rowLabel = type + " Materials row " + position;
  }
  log(record, rowLabel + name + " — " + detail, sheet);
  return record;
}

function renderCO(record, path) {
  const sheet = currentEstimateSheet(record);
  const historyTitle = sheet === "Overview" ? "Estimate History" : sheet ? sheet + " History" : "Activity history";
  const furthest = record.status === "Closed" ? 5 : stages.indexOf(record.status);
  const index = phaseView ?? furthest;
  const stage = stages[index];
  const history = index < furthest;
  let body = history && !["Estimate", "Record"].includes(stage) ? card(stage + " summary", "", details([
    ["PCO predecessor", "PCO-" + record.id + " Rev " + record.pcoRevision], ["Current status", record.status],
    ["Phase codes", phaseCodes(record)], ["Priced estimate", dollars(estimateTotal(record))],
    ["Established budget", dollars(established(record))], ["Customer authorization date", record.customerDate]
  ], stage === "Budget" ? "budget-summary" : "")) : phaseRenderers[stage](record, path);
  if (!history && ["Submit", "Monitor", "Close"].includes(record.status)) {
    body += actions(button("Save changes", "save-record"));
  }
  return heading("CO Log", stageTitles[history ? stage : record.status], reference(record) + " · " + record.title) +
    '<div class="summary">' + badge(record.basis, "neutral") + "</div>" +
    tabs(stages, index, "phase-tab", furthest) + body +
    (["Estimate", "Budget", "Record"].includes(stage) ? "" :
      '<details><summary>' +
      'Approved PCO-' + escapeHTML(record.id) + ' Rev ' + escapeHTML(record.pcoRevision) + ' (read-only)</summary>' +
      '<div>' +
      pcoReview(record) + (record.files || []).map((file, i) => button(file.name, "download", { value: path + ".files:" + i })).join("") + '</div></details>') +
    '<details class="card" id="activity-history"' + (main.querySelector("#activity-history")?.open === false ? "" : " open") +
    '><summary class="card-head">' + historyTitle + '</summary><div class="card-body">' + activityHistory(record) + '</div></details>';
}

function workflowTaskKey(task) {
  return task.id.slice(String(task.record).length + 1);
}

function historyTimestamp(entry) {
  if (!entry?.date || !entry.time) return;
  const stamp = new Date(entry.date + "T" + entry.time.slice(0, 8) + "Z");
  if (Number.isFinite(stamp.getTime())) return stamp.toISOString();
}

function restoreCreationTimes() {
  const historyPrefixes = {
    [pcoApprovalTask]: ["Submitted for PM approval", "Assigned to the Project Manager for approval to estimate."],
    notice: ["Created PCO-"],
    [budgetApprovalTask]: ["PM approval to estimate recorded.", "Created from Rev "],
    [controlsHandoffTask]: ["PM approved submission to Project Controls"],
    [phaseCodeTask]: ["Phase-code request prepared.", "Phase code and budget requested", "Revision sent to Project Controls."],
    estimate: ["Project Controls confirmed the phase codes and budget."],
    [doaTask]: ["PM approved the priced change and customer package"],
    customer: ["Customer approval workflow recorded in My Work."],
    close: ["Change order closed."]
  };
  const records = new Map(state.records.map(record => [record.id, record]));
  for (const record of state.records) {
    record.createdAt ??= historyTimestamp(record.history?.find(entry => entry.text.startsWith("Created PCO-")));
  }
  for (const task of state.tasks) {
    if (task.createdAt) continue;
    const record = records.get(task.record);
    if (!record) continue;
    const [key, revision] = workflowTaskKey(task).split("-rev-");
    const prefixes = historyPrefixes[key.startsWith("close-") ? "close" : key] || [];
    const entry = record.history?.findLast(item =>
      (!revision || item.revision === revision) && prefixes.some(prefix => item.text.startsWith(prefix)));
    task.createdDate ||= key.startsWith("close-") ? record.closedDate : entry?.date;
    const stamp = historyTimestamp(entry);
    if (stamp && (!task.createdDate || task.createdDate === new Date(stamp).toLocaleDateString("en-CA"))) task.createdAt = stamp;
  }
}

function formatWorkDate(value) {
  const parts = clean(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return parts ? parts[2] + "/" + parts[3] + "/" + parts[1] : "—";
}

const localTimestamp = new Intl.DateTimeFormat("en-US", {
  month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit"
});
function formatCreated(value) {
  if (!value?.includes("T")) return formatWorkDate(value);
  const stamp = new Date(value);
  return Number.isFinite(stamp.getTime()) ? localTimestamp.format(stamp) : "—";
}

function taskStatus(task) {
  if (task.superseded) return "Superseded";
  return task.notRequired ? "Not required" : task.done ? "Complete" : "Pending";
}

function workRows() {
  const predecessorKeys = {
    [budgetApprovalTask]: [pcoApprovalTask],
    [controlsHandoffTask]: [budgetApprovalTask],
    [phaseCodeTask]: [controlsHandoffTask, budgetApprovalTask, pcoApprovalTask],
    estimate: [phaseCodeTask],
    [doaTask]: ["estimate"],
    customer: [doaTask, "estimate"],
    allocation: ["customer"],
    ...Object.fromEntries(closeActions.map((_, index) => ["close-" + index, ["customer"]]))
  };
  // Keep legacy schedule tasks in stored history, including those from prior revisions.
  const tasks = state.tasks.filter(task => !["activity", "schedule"].includes(workflowTaskKey(task).split("-rev-")[0]));
  const tasksById = new Map(tasks.map(task => [task.id, task]));
  const recordsById = new Map(state.records.map(record => [record.id, record]));
  function previousTask(task) {
    const prefix = task.record + "-";
    const key = workflowTaskKey(task);
    return (predecessorKeys[key] || []).map(predecessor => tasksById.get(prefix + predecessor)).find(Boolean)?.label || "—";
  }
  const matches = tasks.reverse().filter(task => {
    const record = recordsById.get(task.record);
    const created = task.createdAt || task.createdDate;
    const text = [created, formatCreated(created), task.due, formatWorkDate(task.due), "PCO-" + task.record,
      record && reference(record), record?.title, task.label, previousTask(task), task.owner].join(" ").toLowerCase();
    return (!workStatus || workStatus === taskStatus(task)) && text.includes(workSearch.trim().toLowerCase());
  });
  if (!matches.length) return '<p class="empty">' + (tasks.length ? "No matching tasks." : "No workflow tasks recorded.") + "</p>";
  return table([createdHeading, "Change", "Task", "Previous Task", "Owner", "Due", "Status"], matches.map(task => [
      formatCreated(task.createdAt || task.createdDate),
      '<button class="row-link" type="button" data-action="open" data-value="' + task.record + '">' +
        escapeHTML(changeNumber(recordsById.get(task.record) || { id: task.record })) + '</button>',
      escapeHTML(task.label), escapeHTML(previousTask(task)), escapeHTML(task.owner), escapeHTML(formatWorkDate(task.due)),
      task.done ? badge(taskStatus(task), task.notRequired || task.superseded ? "neutral" : "green") : workflowTaskKey(task) === "notice"
        ? button("Review notice", "review-notice", { className: "compact", value: task.record })
        : task.id === task.record + "-" + pcoApprovalTask
        ? button("Review PCO", "review-pco", { className: "compact", value: task.record })
        : workflowTaskKey(task) === budgetApprovalTask
          ? button("Review estimate", "review-estimate", { className: "compact", value: task.record })
        : workflowTaskKey(task) === controlsHandoffTask
          ? button("Project Controls Submittal", "open-handoff", { className: "compact", value: task.record })
        : workflowTaskKey(task) === doaTask
          ? button("DOA approval", "open", { className: "compact", value: task.record })
        : workflowTaskKey(task) === "estimate" && recordsById.get(task.record)?.status === "Record"
          ? button("Record response", "open", { className: "compact", value: task.record })
        : task.id === task.record + "-" + phaseCodeTask
          ? button("Enter Phase Code", "open", { className: "compact", value: task.record })
        : workflowTaskKey(task) === "customer"
          ? button("Open Submit", "open", { className: "compact", value: task.record })
          : button("Mark complete", "complete-task", { className: "compact", value: task.id })
    ]));
}

function renderWork() {
  return heading("My Work", "My Work", "Review handoffs, customer notices, and closeout actions recorded in this browser.") +
    card("Workflow tasks", "", '<div class="filter-bar"><input type="search" id="work-search" aria-label="Search workflow tasks" placeholder="Search by change, task, or owner" value="' +
      escapeHTML(workSearch) + '"><select id="work-status" aria-label="Filter tasks by status"><option value="">All statuses</option>' +
      ["Pending", "Complete", "Not required", "Superseded"].map(status => '<option' + (workStatus === status ? " selected" : "") + ">" + status + "</option>").join("") +
      '</select></div><div id="work-results">' + workRows() + "</div>");
}

function renderReference() {
  const entries = [
    ["Identify and notify", "Record the deviation against the approved baseline. Document the source, scope, identification date, and notice requirements. Track the customer notice and retain the supporting records."],
    ["Potential change order", "Select the PCO category, subcategory and pricing basis. Record the preliminary impacts and schedule activity. Creating a PCO assigns PM review and optional customer notice tasks in My Work. PM approval opens estimating."],
    ["Lump Sum", "Price the defined scope. Obtain supplier quotes where applicable. Prepare the customer package and confirm the required written authorization before the PM releases the work."],
    ["Time and Materials", "Agree rates, terms, and any ceiling. Track daily labor, equipment, and material records. Verify tickets and reconcile costs before settling the final value."],
    ["Budget and record", "PM budget approval converts the PCO to CO Rev A and creates the Project Controls submittal task. Confirm the phase codes and budget, assemble the package and record PM approval before customer routing."],
    ["Revisions", "Use CO Log → … → Rev before submission or during renegotiation. Changes to scope, cost or schedule require a new revision, PM approval and Project Controls review. Customer approval locks revisions permanently."],
    ["Customer rejection", "Hold for renegotiation sets NOT SUBMITTED. Resubmit unchanged with the same revision and approvals. REJ / VOID permanently closes the CO and assigns budget and schedule reconciliation to Project Controls."],
    ["Customer changes", "Enter the same customer number on the Record tab or CO Log to link contractor COs. Use Customer details in the row menu to record shared approvals and amendments. Each CO keeps its own value and revision history."],
    ["Submit and monitor", "Route the customer package using the project’s approval limits. Retain written approval and payment responsibility. Track actual costs against allocated phase-code budgets."],
    ["Close", "Record completion and final cost. Log the schedule update, Viewpoint update, customer notification, and payment notice. Track customer acceptance and payment with the closeout records."]
  ];
  return heading("Process Reference", "Change Order Management", "Project workflows and approval checkpoints.",
    actions('<a class="button" href="COM_Workflow.svg" target="_blank" rel="noopener">COM_Workflow</a>',
      '<a class="button" href="COM_Relationships.svg" target="_blank" rel="noopener">Application relationships</a>')) +
    card("Workflow guide", "", '<div class="stack">' + entries.map(([title, description]) => "<details><summary>" + escapeHTML(title) +
      '</summary><p class="small">' + escapeHTML(description) + "</p></details>").join("") + "</div>") +
    card("Source examples", "", '<ul class="small"><li>Change Management Wireframes</li><li>500-FM-00-0003 Field Change Notice Log</li>' +
      '<li>500-PR-503-0001 Change Management, Rev C</li><li>Lump Sum Change Order Process</li><li>Time and Materials Change Order Process</li></ul>');
}

let reviewObserver;
function watchReviewEnd() {
  reviewObserver?.disconnect();
  const hint = main.querySelector("#review-scroll-hint");
  if (!hint) return;
  const end = document.createElement("div");
  end.style.height = "1px";
  main.append(end);
  const email = main.querySelector('[data-action="email-controls-approval"]');
  const approval = main.querySelector('[data-action="approve-controls"]');
  reviewObserver = new IntersectionObserver(([entry], observer) => {
    if (!entry.isIntersecting || !end.isConnected) return;
    observer.disconnect();
    hint.textContent = "You’ve reached the bottom. Confirm you’ve read the full estimate before emailing the PM.";
    email.disabled = approval.disabled;
  });
  reviewObserver.observe(end);
}

function render(focus = false) {
  document.querySelector(".project strong").textContent = state.setup.projectTitle;
  document.querySelector(".project small").textContent = projectLabel(" · ");
  const active = ["deviation", "draft", "record", "client-edit", "revision", "revision-history"].includes(view) ? "register" :
    ["pco-approval", "customer-notice"].includes(view) ? "work" : view === "rfi-edit" ? "rfi" : view;
  navigation.innerHTML = [["setup", "Setup"], ["rfi", "RFI Log"], ["register", "CO Log"], ["work", "My Work"], ["reference", "Process Reference"]].map(([key, label]) =>
    '<button type="button" class="nav-button" data-action="nav" data-value="' + key + '"' +
    (active === key ? ' aria-current="page"' : "") + ">" + escapeHTML(label) + "</button>").join("");
  const record = rec();
  const path = "records." + state.records.indexOf(record);
  const screens = {
    setup: renderSetup, rfi: renderRfiLog, "rfi-edit": renderRfiForm, register: renderRegister, deviation: renderDeviation, draft: renderDraft,
    record: () => record.status === "Open" ? renderOpen(record, path) : renderCO(record, path),
    revision: () => record.co ? renderRevision(record) : renderOpen(record, path),
    "revision-history": () => renderRevisionHistory(record),
    work: renderWork, reference: renderReference,
    "pco-approval": () => renderPCOApproval(record, path),
    "customer-notice": () => renderCustomerNotice(record, path),
    "client-edit": renderClientDetails
  };
  main.innerHTML = (storageUnavailable ? banner("Browser storage is unavailable. Keep this page open to retain changes from this session.") : "") + screens[view]();
  if (updateTaxLookup()) persist();
  if (focus) {
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  watchReviewEnd();
}

function nextRevision(revision) {
  let value = [...revision].reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0) + 1;
  let result = "";
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + value % 26) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function task(record, key, label, owner, due = "", createdDate = today()) {
  const id = record.id + "-" + key;
  const existing = state.tasks.find(item => item.id === id);
  if (existing) return;
  const createdAt = createdDate === today() ? new Date().toISOString() : undefined;
  state.tasks.push({ id, record: record.id, label, owner, due, createdDate, createdAt, done: false });
}

function queuePCOApproval(record) {
  task(record, pcoApprovalTask, "Approve PCO for estimating", pmRole);
}

function queueBudgetApproval(record) {
  task(record, budgetApprovalTask, "PM Review and Approval", pmRole);
}

function queueControlsHandoff(record) {
  task(record, controlsHandoffTask, "Submit to Project Controls", "PCM", "", record.controlsApproval.date);
}

function queueDOAApproval(record) {
  const choices = eligibleApprovers(record.customerValue);
  const owner = choices.includes(record.doaApprover) ? record.doaApprover : "DOA approver";
  const label = "DOA review and approval";
  const id = record.id + "-" + doaTask;
  // Older records assigned customer routing immediately after PM approval.
  const existing = state.tasks.find(item => item.id === id || item.id === record.id + "-customer");
  if (!existing) {
    task(record, doaTask, label, owner);
    return true;
  }
  if (existing.id === id && existing.label === label && existing.owner === owner && !existing.done) return false;
  Object.assign(existing, { id, label, owner, done: false });
  return true;
}

function finishTask(record, key) {
  const entry = state.tasks.find(item => item.id === record.id + "-" + key);
  if (entry) entry.done = true;
}

function queueCustomerTask(record, label) {
  const existing = state.tasks.find(item => item.id === record.id + "-customer");
  if (existing) Object.assign(existing, { label, done: false, owner: "PCM" });
  else task(record, "customer", label, "PCM");
}

function log(record, text, sheet) {
  const stamp = new Date().toISOString();
  record.history.push({ date: stamp.slice(0, 10), time: stamp.slice(11, 19), text, sheet, number: changeNumber(record), revision: record.co ? record.coRevision : record.pcoRevision });
}

function assignCONumber(record) {
  if (record.co) return;
  const predecessor = reference(record);
  record.co = Math.max(0, ...state.records.map(item => item.co || 0)) + 1;
  record.coRevision = "A";
  log(record, predecessor + " became " + reference(record) + " after PM budget approval.", "Review");
}

function transition(record, status, message, sheet) {
  record.status = status;
  phaseView = null;
  log(record, message, sheet);
  persist(message);
  render(true);
}

function warnField(field, message) {
  const input = typeof field === "string"
    ? main.querySelector('[data-bind$=".' + field + '"], [data-upload$=".' + field + '"]')
    : field;
  if (!input?.willValidate) return notify(message, true);
  if (message) input.setCustomValidity(message);
  input.reportValidity();
  if (message) input.setCustomValidity("");
  return false;
}

function validInputs(ignoreRequired = false) {
  for (const input of main.querySelectorAll("input, select, textarea")) {
    if (!input.willValidate) continue;
    if (!input.validity.valid && !(ignoreRequired && input.validity.valueMissing)) return warnField(input);
    if (!ignoreRequired && input.required && !clean(input.value)) return warnField(input, "Please fill out this field.");
  }
  return true;
}

function validPCO(record) {
  return validCategory(record) && ["title", "source", "identified", "scope", "basis"].every(key => clean(record[key]));
}

function openRecord(id, tab = "") {
  selected = Number(id);
  const record = rec();
  if (!record) return;
  if (record.status === "Record") defaultCustomerValue(record);
  estimateTab = Math.max(0, estimateTabs.indexOf(tab));
  phaseView = tab && record.status !== "Estimate" ? 0 : null;
  view = "record";
  render(true);
}

function saveDownload(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadFile(path, index, preview = false) {
  const file = read(path)?.[index];
  if (!file) return;
  const data = Uint8Array.from(atob(file.data), character => character.charCodeAt(0));
  if (preview && previewType(file)) {
    const url = URL.createObjectURL(new Blob([data], { type: previewType(file) }));
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return;
  }
  saveDownload(file.name, new Blob([data], { type: "application/octet-stream" }));
}

function downloadSummary(record) {
  const lines = [reference(record), "PCO-" + record.id + " Rev " + record.pcoRevision, record.title, "",
    "Customer: " + clean(state.setup.customer), "Contract: " + clean(state.setup.contractNumber),
    "Customer change number: " + clean(record.customerNumber), "Pricing basis: " + record.basis,
    "Phase codes: " + phaseCodes(record), "Change Order Value (USD): " + dollars(changeOrderValue(record)),
    "Schedule estimate:", ...scheduleSummary(record).split("\r\n"), "", "Scope of work", (record.estimateScope ?? record.scope), "", "Attachments",
    ...supportingFiles(record).map(file => file.name), clean(record.accLink)];
  saveDownload(reference(record).replaceAll(" ", "-") + "-summary.txt", new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
}

function attachmentData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",")[1] });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

let fileQueue = Promise.resolve();
function addAttachments(path, files, single) {
  if (!files.length) return;
  const attachmentState = state;
  const batch = Array.from(files).slice(0, single ? 1 : files.length);
  fileQueue = fileQueue.then(async () => {
    if (state !== attachmentState) return;
    if (batch.some(file => file.size > 1024 * 1024)) {
      render();
      return warnField(main.querySelector('[data-upload="' + path + '"]'), "Choose files of 1 MB or less for this browser prototype.");
    }
    const previous = read(path) || [];
    const next = await Promise.all(batch.map(attachmentData));
    if (path.endsWith(".estimateFiles")) next.forEach(file => { file.uploadId = crypto.randomUUID(); });
    if (state !== attachmentState) return;
    write(path, single ? next : [...previous, ...next]);
    if (!persist("Files attached.")) write(path, previous);
    render();
  }).catch(() => warnField(main.querySelector('[data-upload="' + path + '"]'), "The browser could not read the selected files."));
}

function updateTotals(path, input) {
  const keys = path.split(".");
  if (keys[0] === "setup" && contractValueKeys.has(keys[1])) {
    const values = clientContractTotals(clientTotals().buckets);
    for (const [key] of contractValueFields) {
      const field = main.querySelector('[data-bind="setup.' + key + '"]');
      if (field && field !== input) field.value = currencyDisplay(values[key]);
    }
  }
  if (keys[2] === "pricing") {
    const [, recordIndex, , group, rowIndex, fieldName] = keys;
    const record = state.records[recordIndex];
    const rows = record.pricing[group];
    const row = rows[rowIndex];
    const labor = group === "direct" || group === "indirect";
    if (labor && laborRateHours[fieldName + "Rate"]) {
      const rateField = main.querySelector('[data-bind="' + path + 'Rate"]');
      if (rateField) rateField.required = clean(row[fieldName]) !== "";
    }
    if (fieldName === "unit" && pricingSheets[group] === "Equipment") {
      const rowPath = keys.slice(0, 5).join(".");
      for (const key of equipmentPricingFields) {
        const field = main.querySelector('[data-bind="' + rowPath + "." + key + '"]');
        if (field) field.disabled = !equipmentUnits.includes(row.unit);
      }
    }
    if (["name", "unit"].includes(fieldName) && input.type !== "number") {
      const rates = labor ? state.setup.labor : state.setup.equipment;
      const rate = rates?.find(entry => clean(entry.name).toLowerCase() === clean(row.name).toLowerCase());
      const period = labor ? "hourly" : { Hour: "hourly", Week: "weekly", Month: "monthly" }[row.unit];
      if (rate && period && clean(rate[period]) && clean(row.stRate) === "") {
        row.stRate = rate[period];
        const rateField = main.querySelector('[data-bind="' + keys.slice(0, 5).join(".") + '.stRate"]');
        if (rateField) rateField.value = currencyDisplay(row.stRate);
      }
    }
    if (taxGroups.includes(group)) {
      const required = needsTaxSelection(group, row);
      for (const field of input.closest("tr").querySelectorAll('select[data-bind$=".tax"], select[data-bind$=".unit"]')) {
        field.required = required;
      }
    }
    const line = main.querySelector('[data-line="' + keys.slice(0, 5).join(".") + '"]');
    const section = group === "materials" ? materialSection(row) : group;
    const subtotal = main.querySelector('[data-subtotal="' + section + '"]');
    if (line) line.textContent = dollars(lineCost(group, row));
    if (subtotal) {
      const items = group === "materials" ? rows.filter(item => materialSection(item) === section) : rows;
      subtotal.textContent = dollars(items.reduce((total, item) => total + lineCost(group, item), 0));
    }
  }
  if (keys[2] === "budget" && keys.at(-1) === "actual") {
    const record = state.records[keys[1]];
    record.actual = record.budget.some(row => clean(row.actual)) ? round(record.budget.reduce((total, row) => total + num(row.actual), 0)) : "";
    document.querySelector("#actual-total").textContent = dollars(record.actual);
  }
}

function createPCO() {
  if (!validPCO(state.draft)) return notify("Complete the required change details first.", true);
  const id = Math.max(0, ...state.records.map(record => record.id)) + 1;
  const record = { ...state.draft, id, createdAt: new Date().toISOString(), pcoRevision: "A", status: "Open", history: [] };
  state.records.push(record);
  state.draft = {};
  log(record, "Created PCO-" + id + " Rev A");
  queuePCOApproval(record);
  log(record, "Submitted for PM approval");
  const due = noticeDate(record);
  task(record, "notice", "Review and send the customer notice", "PCM", /^\d{4}-/.test(due) ? due : "");
  persist("PCO-" + id + " Rev A assigned to the Project Manager for approval to estimate.");
  openRecord(id);
}

function requestBudget(record, draftOnly = false) {
  if (record.status !== "Estimate") return;
  if (!validInputs()) return;
  const breakdown = estimateBreakdown(record);
  const missing = missingBudgetRequirements(record, breakdown);
  if (missing.length) return notify(budgetRequestMessage(missing), true);
  if (record.controlsApproval?.key !== estimateApprovalKey(record)) return notify("Record PM approval for this estimate first.", true);
  const requested = round(breakdown.reduce((total, row) => total + row.requested, 0));
  if (draftOnly) {
    window.location.href = emailDraft(budgetEmailDraft(record, requested), state.setup.projectControlsEmail);
    return;
  }
  record.estimatedBudget = breakdown;
  record.handoffDate = today();
  const delta = budgetAdjustment(record);
  if (delta == null) {
    record.budget = [{ code: record.budget?.[0]?.code || "", scope: record.title, requested, established: "" }];
  } else {
    record.budget = record.revision.budget.map(row => ({ ...row, priorBudget: row.established }));
  }
  record.budgetEmailDraft = budgetEmailDraft(record, requested);
  finishTask(record, controlsHandoffTask);
  const work = delta == null ? "Open phase code and establish budget · " + dollars(requested) :
    delta === 0 ? "Acknowledge revision and confirm schedule" : "Adjust budget by " + signedAmount(delta) + " and confirm schedule";
  task(record, phaseCodeTask, work, "Project Controls");
  transition(record, "Budget", record.revision ? "Revision sent to Project Controls. " + controlsRequest(record) :
    "Phase code and budget requested from Project Controls.", estimateTabs[estimateTab]);
}

function packageAction(record, additional, email) {
  if (record.status !== "Record" || !validInputs()) return;
  if (additional && (!record.pmApproved || !needsAdditionalApproval(record) ||
      !eligibleApprovers(record.customerValue).includes(record.doaApprover))) return;
  if (email) {
    window.location.href = packageEmail(record, additional);
    return;
  }
  const dialog = main.querySelector("#response-dialog");
  const role = additional ? record.doaApprover : pmRole;
  dialog.innerHTML = '<form id="package-response-form">' +
    '<h2 id="response-title">' + escapeHTML(role) + ' response</h2>' +
    '<p class="small">' + escapeHTML(reference(record)) + ' · ' + dollars(record.customerValue) + '</p>' +
    field("", "Response", { name: "decision", type: "select", required: true,
      choices: ["Approved", "Changes requested", "Declined"] }) +
    field("", "Response date", { name: "date", type: "date", required: true, value: today() }) +
    (additional ? field("", "Approval evidence", { name: "evidence", type: "select",
      choices: ["Signature", "Eligible email to PM"] }) : "") +
    actions(button("Cancel", "cancel-response"), '<button class="button primary">Save response</button>') + '</form>';
  const form = dialog.querySelector("form");
  form.elements.date.max = today();
  if (additional) {
    form.elements.date.min = record.pmApproved;
    const evidence = form.elements.evidence;
    evidence.closest("label").hidden = true;
    form.elements.decision.onchange = () => {
      evidence.required = form.elements.decision.value === "Approved";
      evidence.closest("label").hidden = !evidence.required;
    };
  }
  dialog.onclose = () => dialog.replaceChildren();
  dialog.showModal();
}

function recordPackageResponse(record, form) {
  const {decision, date, evidence} = Object.fromEntries(new FormData(form));
  const additional = Boolean(form.elements.evidence);
  const approver = additional ? record.doaApprover : "";
  const role = approver || pmRole;
  if (decision !== "Approved") {
    log(record, role + " response on " + date + ": " + decision + ".", "Record");
    persist("Response recorded. Approval is still pending.");
    render();
    return;
  }
  const amount = num(record.customerValue);
  const needsCommercials = amount > commercialsReviewThreshold;
  if ((additional || amount <= pmLimit) && !clean(state.setup.contact)) {
    form.closest("dialog").close();
    return notify("Enter the customer point of contact in Setup.", true);
  }
  if (additional) {
    record.internalDate = date;
    record.internalEvidence = evidence;
    finishTask(record, doaTask);
    log(record, role + " approved " + dollars(amount) + " on " + date + " (" + evidence + ").", "Record");
  } else {
    record.pmPackage = true;
    record.pmApproved = date;
    finishTask(record, "estimate");
    log(record, "PM approved the priced change and customer package for " + dollars(amount) + " on " + date + ".", "Record");
    if (amount > pmLimit) {
      queueDOAApproval(record);
      persist("PM approval recorded. Additional approval is required.");
      render();
      return;
    }
  }
  record.approvalRoute = approvalSteps(approver, needsCommercials);
  record.doaApprovalRequired = Boolean(approver);
  record.commercialsReviewRequired = needsCommercials;
  queueCustomerTask(record, needsCommercials ? "Obtain Commercials VP signature and route the package to the Customer" : "Route the package to the Customer");
  transition(record, "Submit", "Customer approval workflow recorded in My Work.");
}

function recordCustomerRouting(record) {
  if (record.status !== "Submit" || (TacoModel.client(state, record).sentDate && !record.renegotiating)) return;
  const pending = pendingCustomerApproval(record);
  if (pending) return notify(pending, true);
  const client = TacoModel.shared(state, record) || (record.clientLog ??= {});
  const date = today();
  client.sentDate ||= date;
  if (client.status === notSubmitted) delete client.status;
  for (const item of linkedChanges(record)) {
    if (item.status !== "Submit") continue;
    const resubmitting = item.renegotiating;
    if (resubmitting) item.resubmittedDate = date;
    delete item.renegotiating;
    queueCustomerTask(item, "Record customer authorization and PM release");
    log(item, (resubmitting ? "Resubmitted" : "Routed") + " to the customer on " + date + ".", "Submit");
  }
  persist("Customer routing recorded.");
  render();
}

function startMonitor(record) {
  if (record.status !== "Submit" || record.renegotiating) return notify("Record customer routing first.", true);
  if (!validInputs()) return;
  const pending = pendingCustomerApproval(record);
  if (pending) return notify(pending, true);
  if (!TacoModel.client(state, record).sentDate) return notify("Record customer routing first.", true);
  if (needsAdditionalApproval(record) && (record.internalDate > record.customerDate ||
      (record.commercialsReviewRequired && record.commercialsSignatureDate > record.customerDate))) {
    return warnField("customerDate", "Customer authorization must follow the required internal approvals.");
  }
  if (!record.customerDate) return warnField("customerDate", "Enter the customer authorization date.");
  if (!record.customerEvidence) return warnField("customerEvidence", "Select the written customer authorization.");
  if (!record.approvalFiles?.length) return warnField("approvalFiles", "Attach evidence of customer authorization.");
  if (!record.paymentCommitment) return warnField("paymentCommitment", "Confirm the written customer payment commitment.");
  if (!record.pmRelease) return warnField("pmRelease", "Confirm PM authorization to release the work.");
  const shared = TacoModel.shared(state, record);
  if (shared && !shared.approvalDate && record.customerEvidence === "Signed change order") shared.approvalDate = record.customerDate;
  finishTask(record, "customer");
  transition(record, "Monitor", "Written authorization and PM release recorded.");
}

function handleRecordAction(action) {
  const record = rec();
  switch (action) {
    case "save-record":
      if (!validInputs()) return;
      if (!persist("Change order saved.")) return;
      view = "register";
      render(true);
      return;
    case "create-revision": createRevision(record); return;
    case "revise": {
      if (view !== "revision" || record.co || !canRevise(record)) return;
      if (!validInputs()) return;
      record.pcoRevision = nextRevision(record.pcoRevision);
      log(record, "Saved " + reference(record));
      persist("Saved " + reference(record) + ".");
      openRecord(record.id);
      return;
    }
    case "escalate":
      task(record, "followup", "Review unresolved change follow-up", "PCM’s superior");
      persist("Follow-up added to My Work.");
      return;
    case "skip-notice":
    case "record-notice": {
      if (view !== "customer-notice" || !record) return;
      const notice = pendingNotice(record);
      if (!notice) return;
      notice.done = true;
      const skipped = action === "skip-notice";
      if (skipped) notice.notRequired = true;
      else notice.sentDate = today();
      const message = skipped ? "Customer notice marked as not required." : "Customer notice recorded as sent on " + notice.sentDate + ".";
      log(record, message, "Customer notice");
      if (!persist(message)) {
        notice.done = false;
        delete notice.notRequired;
        delete notice.sentDate;
        record.history.pop();
        return;
      }
      view = "work";
      render(true);
      return;
    }
    case "approve-pco": {
      if (view !== "pco-approval" || record.status !== "Open") return;
      const approval = state.tasks.find(item => item.id === record.id + "-" + pcoApprovalTask);
      if (!validCategory(record)) return notify("Complete the PCO category and subcategory in Change details before recording PM approval.", true);
      if (!approval || approval.done || !validPCO(record)) return notify("Complete the PCO details before recording PM approval.", true);
      record.estimateScope = record.scope;
      record.advanceDate = today();
      finishTask(record, pcoApprovalTask);
      queueBudgetApproval(record);
      estimateTab = 0;
      view = "record";
      transition(record, "Estimate", "PM approval to estimate recorded. CO estimate opened.");
      return;
    }
    case "email-controls-approval":
    case "approve-controls": {
      if (record.status !== "Estimate" || !validInputs()) return;
      const missing = missingBudgetRequirements(record, estimateBreakdown(record));
      if (missing.length) return notify(budgetRequestMessage(missing), true);
      const total = estimateTotal(record);
      if (action === "email-controls-approval") {
        if (!main.querySelector('[data-action="email-controls-approval"]:enabled')) return;
        window.location.href = emailDraft(budgetEmailDraft(record, total, true), state.setup.pmEmail);
        return;
      }
      record.approvedRates = revisionRates();
      record.estimatedBudget = estimateBreakdown(record);
      record.controlsApproval = { key: estimateApprovalKey(record), date: today() };
      finishTask(record, budgetApprovalTask);
      assignCONumber(record);
      queueControlsHandoff(record);
      log(record, "PM approved submission to Project Controls for " + dollars(total) + ".", "Review");
      const notice = pendingNotice(record);
      if (notice) {
        notice.done = true;
        notice.notRequired = true;
        log(record, "Customer notice marked as not required because the PM approved the budget without a recorded notice.", "Customer notice");
      }
      persist("PM approval recorded for " + reference(record) + ".");
      render();
      return;
    }
    case "email-budget": requestBudget(record, true); return;
    case "request-budget": requestBudget(record); return;
    case "record-co": {
      if (!validInputs()) return;
      const codes = record.budget.map(row => clean(row.code).toLowerCase());
      const missing = codes.indexOf("");
      if (missing >= 0) return warnField("budget." + missing + ".code", "Enter the phase code.");
      const duplicate = codes.findIndex((code, i) => codes.indexOf(code) !== i);
      if (duplicate >= 0) return warnField("budget." + duplicate + ".code", "Use a distinct phase code for each budget row.");
      if (record.revision && round(established(record)) < estimateTotal(record)) {
        return warnField("budget.0.established", "The established amounts must total at least " + dollars(estimateTotal(record)) + " for this revision.");
      }
      if (record.revision && !record.budgetConfirmed) return warnField("budgetConfirmed", "Confirm Project Controls acknowledgment and the established budget.");
      if (record.revision && !record.scheduleConfirmed) return warnField("scheduleConfirmed", "Confirm the schedule review with Project Controls.");
      if (!record.revision) {
        for (const row of record.budget) {
          if (!clean(row.established)) row.established = row.requested;
        }
      }
      record.budgetConfirmed = true;
      record.controlsDate = today();
      defaultCustomerValue(record);
      if (record.revision) log(record, "Project Controls acknowledged the revision and confirmed the schedule. Budget " +
        dollars(established(record)) + ".", "Revision");
      finishTask(record, phaseCodeTask);
      task(record, "estimate", "Approve priced change and customer package", "Project Manager");
      transition(record, "Record", "Project Controls confirmed the phase codes and budget.");
      return;
    }
    case "summary": downloadSummary(record); return;
    case "record-routing": recordCustomerRouting(record); return;
    case "hold-customer":
    case "void-customer":
      if (record.status !== "Submit" || !customerDisposition(record, action === "void-customer" ? rejected : notSubmitted)) return;
      phaseView = null;
      persist(action === "void-customer" ? "Closed as REJ / VOID." : "Held for renegotiation.");
      render(true);
      return;
    case "monitor-co": startMonitor(record); return;
    case "budget-breakdown":
      if (!validInputs()) return;
      task(record, "allocation", "Review the phase-code budget breakdown", "Project Controls");
      persist("Budget breakdown added to My Work.");
      return;
    case "prepare-close":
      if (!validInputs()) return;
      record.finalCost ??= record.actual;
      transition(record, "Close", "Closeout started.");
      return;
    case "close-co":
      if (!validInputs()) return;
      if (!record.completed) return warnField("completed", "Enter the completion date.");
      if (clean(record.finalCost) === "") return warnField("finalCost", "Enter the final cost.");
      if (!record.noCharges) return warnField("noCharges", "Confirm that no further charges are expected.");
      record.closedDate = today();
      closeActions.forEach(([owner, label], index) => task(record, "close-" + index, label, owner));
      transition(record, "Closed", "Change order closed. Follow-up actions are in My Work.");
  }
}

function changeRow(action, value) {
  if (lockedEstimateSection(value)) return;
  const [path, argument] = value.split(":");
  const rows = read(path) || [];
  if (action === "add-row") {
    const group = path.split(".").at(-1);
    const tax = taxGroups.includes(group) ? "" : group === "owned" ? "Equipment use tax" : "None";
    rows.push(group === "materials" ? { type: argument, tax } : path.endsWith(".schedule.rows") ? {} : { tax });
    write(path, rows);
    logPricingChange(path, "Added", rows.length - 1);
  } else {
    logPricingChange(path, "Removed", argument);
    rows.splice(Number(argument), 1);
    write(path, rows);
  }
  persist();
  render();
  if (action === "add-row") main.querySelector('[data-bind^="' + path + "." + (rows.length - 1) + '."]')?.focus();
}

document.addEventListener("click", event => {
  const target = event.target.closest("button[data-action]");
  if (!target) return;
  const { action, value } = target.dataset;
  switch (action) {
    case "nav": view = value; render(true); break;
    case "email-package":
    case "package-response": packageAction(rec(), value === "DOA approver", action === "email-package"); break;
    case "cancel-response": main.querySelector("#response-dialog").close(); break;
    case "edit-rfi":
      selectedRfi = value === "" ? null : Number(value);
      view = "rfi-edit";
      render(true);
      main.querySelector('[name="number"]').focus();
      break;
    case "setup-tab": setupTab = Number(value); render(); break;
    case "estimate-tab":
      if ([pricingSheets.direct, pricingSheets.indirect, pricingSheets.motor, pricingSheets.materials].includes(estimateTabs[estimateTab]) && !validInputs()) break;
      estimateTab = Number(value);
      render();
      break;
    case "phase-tab":
      phaseView = Number(value);
      if (phaseView === 0 && rec().status !== "Estimate") estimateTab = 0;
      render();
      break;
    case "save-setup": {
      if (!validInputs()) break;
      persist(workspace.sql ? "Project setup saved to SQLite." : "Project setup saved in this browser.");
      render();
      break;
    }
    case "deviation": view = "deviation"; render(true); break;
    case "start-pco":
      if (!validInputs() || !clean(state.draft.source) || !clean(state.draft.scope)) break;
      state.draft.identified ||= today();
      draftStep = 0;
      view = "draft";
      persist();
      render(true);
      break;
    case "draft-tab": draftStep = Number(value); render(); break;
    case "next-draft":
      if (!validInputs()) break;
      if (draftStep === 0 && !validPCO(state.draft)) { notify("Complete all required change details.", true); break; }
      draftStep += 1;
      render();
      break;
    case "create-pco": createPCO(); break;
    case "open": openRecord(value); break;
    case "open-revision":
    case "revision-history": {
      if (view !== "register") break;
      const record = state.records.find(item => item.id === Number(value));
      if (!record || (action === "open-revision" ? !canRevise(record) : !record.co)) break;
      selected = record.id;
      view = action === "open-revision" ? "revision" : "revision-history";
      render(true);
      break;
    }
    case "review-estimate": openRecord(value, "Review"); break;
    case "open-handoff": openRecord(value, "Submit"); break;
    case "review-notice":
      selected = Number(value);
      if (rec() && pendingNotice(rec())) { view = "customer-notice"; render(true); }
      break;
    case "review-pco":
      selected = Number(value);
      if (rec()?.status === "Open") { view = "pco-approval"; render(true); }
      break;
    case "client-edit":
      selected = Number(value);
      if (rec()) { view = "client-edit"; render(true); }
      break;
    case "add-log-note": case "edit-log-note": {
      const dialog = main.querySelector("#log-notes-dialog");
      const editing = action === "edit-log-note";
      dialog.dataset.noteIndex = editing ? value : "";
      dialog.querySelector("#log-notes-title").textContent = editing ? "Edit Log Note" : "Add Log Note";
      dialog.querySelector("#log-notes-input").value = editing ? logNoteLines()[Number(value)] : "";
      dialog.showModal();
      break;
    }
    case "cancel-log-note":
      main.querySelector("#log-notes-dialog").close();
      break;
    case "save-client":
      if (!validInputs() || !saveClientStatus(rec(), main.querySelector('[name="clientStatus"]').value)) break;
      persist("Client log updated.");
      view = "register";
      render(true);
      break;
    case "print-register": window.print(); break;
    case "toggle-log-section": {
      if (collapsedLogSections.has(value)) collapsedLogSections.delete(value);
      else collapsedLogSections.add(value);
      refreshLogFromControl(action, value);
      break;
    }
    case "sort-log": {
      const column = Number(value);
      const direction = logSort?.column === column && logSort.direction === "ascending" ? "descending" : "ascending";
      logSort = { column, direction };
      refreshLogFromControl(action, value);
      break;
    }
    case "add-row": case "remove-row": changeRow(action, value); break;
    case "view-document":
    case "download": downloadFile(...value.split(":"), action === "view-document"); break;
    case "remove-file": {
      const [path, index] = value.split(":");
      if (lockedPCOField(path)) break;
      read(path).splice(Number(index), 1);
      persist("File removed.");
      render();
      break;
    }
    case "complete-task": {
      const entry = state.tasks.find(task => task.id === value);
      if (entry && ![pcoApprovalTask, budgetApprovalTask, controlsHandoffTask, phaseCodeTask, doaTask, "notice", "customer"].includes(workflowTaskKey(entry))) {
        entry.done = true;
        persist("Task marked complete.");
        render();
      }
      break;
    }
    default: handleRecordAction(action);
  }
});

main.addEventListener("submit", event => {
  if (event.target.id === "package-response-form") {
    event.preventDefault();
    recordPackageResponse(rec(), event.target);
    return;
  }
  if (event.target.id === "rfi-form") {
    event.preventDefault();
    const values = new FormData(event.target);
    const number = clean(values.get("number"));
    const subject = clean(values.get("subject"));
    if (!number || !subject) {
      warnField(event.target.elements.namedItem(!number ? "number" : "subject"), "Please fill out this field.");
      return;
    }
    const entry = { number, subject, submitted: values.get("submitted"), status: values.get("status") };
    const rfis = state.rfis ??= [];
    entry.createdAt = selectedRfi == null ? new Date().toISOString() : rfis[selectedRfi].createdAt;
    rfis[selectedRfi ?? rfis.length] = entry;
    persist("RFI saved.");
    view = "rfi";
    render(true);
    return;
  }
  if (event.target.id !== "log-note-form") return;
  event.preventDefault();
  const dialog = event.target.closest("dialog");
  const text = clean(dialog.querySelector("#log-notes-input").value);
  if (!text) return;
  const lines = logNoteLines();
  const index = dialog.dataset.noteIndex;
  if (index === "") lines.push(text);
  else lines[Number(index)] = text;
  state.setup.clientNotes = lines.join("\n");
  persist("Log note saved.");
  dialog.close();
  const notes = main.querySelector(".register-notes");
  notes.innerHTML = renderLogNotes();
  if (index !== "") notes.querySelectorAll("[data-action=edit-log-note]")[Number(index)]?.focus();
});

main.addEventListener("focusout", ({ target }) => {
  if (target.hasAttribute("data-currency-min") && !target.readOnly && !target.validity.customError) {
    const [source, key] = target.dataset.bind.split(".");
    const value = source === "setup" && contractValueKeys.has(key)
      ? clientContractTotals(clientTotals().buckets)[key] : target.value.replace(/[$,]/g, "");
    target.value = currencyDisplay(value);
  }
});

main.addEventListener("input", ({ target }) => {
  if (target.dataset.history) {
    historyFilters[target.dataset.history] = target.value;
    main.querySelector("#history-results").innerHTML = activityHistory(rec(), true);
    return;
  }
  if (target.id === "work-search" || target.id === "work-status") {
    if (target.id === "work-search") workSearch = target.value;
    else workStatus = target.value;
    main.querySelector("#work-results").innerHTML = workRows();
    return;
  }
  if (target.id === "register-search" || target.id === "register-filter") {
    if (target.id === "register-search") search = target.value;
    else filter = target.value;
    document.querySelector("#register-results").innerHTML = registerRows();
    return;
  }
  const path = target.dataset.bind;
  if (!path || target.disabled || lockedEstimateSection(path) || path.endsWith(".customerNumber")) return;
  let value = target.type === "checkbox" ? target.checked : target.value;
  if (target.hasAttribute("data-currency-min")) {
    const entered = clean(target.value);
    value = entered.replace(/[$,]/g, "");
    const min = Number(target.dataset.currencyMin);
    const validAmount = /^-?\$?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?|\.\d{1,2})$/.test(entered) &&
      Number.isFinite(Number(value)) && Number(value) >= min;
    target.setCustomValidity(entered && !validAmount
      ? "Enter a dollar amount with up to two decimal places" + (min === 0 ? " and a value of zero or more." : ".")
      : "");
    if (target.validity.customError) return;
    if (!entered) target.value = "";
  } else if (target.type === "number" && !target.validity.valid) return;
  if ((path.includes(".pricing.") || path.includes(".schedule.rows.")) && !pricingBefore.has(target)) {
    pricingBefore.set(target, { ...read(path.slice(0, path.lastIndexOf("."))) });
  }
  if (value && (path.endsWith(".clientLog.sentDate") || path.endsWith(".clientLog.approvalDate") ||
      path.endsWith(".clientLog.preliminaryDate"))) {
    const pending = pendingCustomerApproval(rec());
    if (pending) {
      target.value = read(path) || "";
      return warnField(target, pending);
    }
  }
  write(path, value);
  if (path.endsWith(".internalDate") || path.endsWith(".internalEvidence") || path.endsWith(".commercialsSignatureDate")) {
    const pending = pendingCustomerApproval(rec());
    main.querySelector("#pending-approval").textContent = pending;
    const routing = main.querySelector('[data-action="record-routing"]');
    if (routing) routing.disabled = Boolean(pending);
    for (const input of main.querySelectorAll('[data-bind$=".customerDate"], [data-bind$=".customerEvidence"]')) {
      input.disabled = Boolean(pending || routing);
    }
  }
  if (path.endsWith(".doaApprover")) {
    if (rec().pmApproved) queueDOAApproval(rec());
    const enabled = rec().pmApproved && eligibleApprovers(rec().customerValue).includes(value);
    for (const button of main.querySelectorAll('#package-approvals button[data-value="DOA approver"]')) button.disabled = !enabled;
  }
  if (path.endsWith(".pcoCategory") && !lockedPCOField(path)) {
    const base = path.slice(0, -".pcoCategory".length);
    write(base + ".pcoSubcategory", "");
    main.querySelector('[data-bind="' + base + '.pcoSubcategory"]').closest("label").outerHTML = subcategoryField(base);
  }
  if (path === "setup.stateTax") delete state.setup.stateTaxSource;
  if (path === "setup.projectAddress") updateTaxLookup();
  updateTotals(path, target);
  persist();
});

main.addEventListener("change", ({ target }) => {
  const [root, index, fieldKey] = target.dataset.bind?.split(".") || [];
  const labels = { customerNumber: "Customer CO Number", estimateScope: "Description of work" };
  if (root === "records" && labels[fieldKey]) {
    const record = state.records[index];
    const before = clean(target.defaultValue);
    if (fieldKey === "customerNumber") {
      try {
        write(target.dataset.bind, target.value);
        target.value = record.customerNumber;
      } catch (error) {
        record.customerNumber = target.value = before;
        notify(error.message, true);
        return;
      }
    }
    const after = clean(record[fieldKey]);
    if (before !== after) {
      const source = view === "register" ? "CO Log" : record.status === "Record" ? "Record" : estimateTabs[estimateTab];
      log(record, labels[fieldKey] + " changed from " + (before || "blank") + " to " + (after || "blank"), source);
      target.defaultValue = after;
      persist();
      if (view === "register") refreshCustomerLink(target);
      if (view === "record") main.querySelector("#activity-history .card-body").innerHTML = activityHistory(record);
    }
  }
  if (pricingBefore.has(target) && target.validity.valid) {
    const record = logPricingChange(target.dataset.bind, null, null, pricingBefore.get(target));
    pricingBefore.delete(target);
    if (record) {
      persist();
      main.querySelector("#activity-history .card-body").innerHTML = activityHistory(record);
    }
  }
  if (target.dataset.upload) addAttachments(target.dataset.upload, target.files, target.dataset.single === "true");
});

for (const type of ["dragover", "dragleave", "drop"]) {
  main.addEventListener(type, event => {
    const target = event.target.closest("[data-drop]");
    if (!target) return;
    event.preventDefault();
    target.classList.toggle("dragover", type === "dragover");
    if (type === "drop") addAttachments(target.dataset.drop, event.dataTransfer.files, target.dataset.single === "true");
  });
}

window.addEventListener("beforeprint", () => {
  const printRegister = document.querySelector("#print-register");
  if (printRegister) printRegister.innerHTML = renderPrintRegister();
});
window.addEventListener("afterprint", () => {
  const printRegister = document.querySelector("#print-register");
  if (printRegister) printRegister.replaceChildren();
});

async function initializeWorkspace() {
  try {
    const data = await workspace.load();
    if (!data) return;
    state = data;
    TacoModel.upgradeCategories(state);
    state.setup = TacoModel.projectSetup(state.setup);
  } catch (error) {
    main.textContent = "Workspace could not open. " + error.message;
    return;
  }
  const savedTaskCount = state.tasks.length;
  let updatedDOA = false;
  for (const client of [...Object.values(state.customerOrders || {}), ...state.records.map(item => item.clientLog)]) {
    if (client?.status === "Not Submitted") client.status = notSubmitted;
    if (client?.status === "Rejected or Voided") client.status = rejected;
  }
  for (const record of state.records) {
    if (record.status !== "Record" || !record.pmApproved || (record.internalDate && record.internalEvidence)) continue;
    defaultCustomerValue(record);
    if (needsAdditionalApproval(record) && queueDOAApproval(record)) updatedDOA = true;
  }
  state.records.filter(record => record.status === "Open").forEach(queuePCOApproval);
  state.records.filter(record => record.status === "Estimate").forEach(record => {
    if (record.controlsApproval) queueControlsHandoff(record);
    else queueBudgetApproval(record);
  });
  const approvedPCOs = state.records.filter(record => !record.co && record.status !== "Open" &&
    (record.controlsApproval || ["Budget", "Record"].includes(record.status)));
  approvedPCOs.forEach(assignCONumber);
  restoreCreationTimes();
  if (updatedDOA || approvedPCOs.length || state.tasks.length !== savedTaskCount) persist();
  render();
}

initializeWorkspace();

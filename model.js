"use strict";

// One customer order can cover multiple contractor COs. Blank numbers stay independent.
const TacoModel = (() => {
  const clean = value => String(value ?? "").trim();
  const num = value => Number(value) || 0;
  const round = value => Math.round((value + Number.EPSILON) * 100) / 100;
  const pcoCategories = {
    "Scope Changes": ["Owner Requested Change", "Scope Addition", "Scope Reduction / Credit", "Quantity Variance"],
    "Engineering & Design": ["Design Change", "Design Error or Omission"],
    "Site Conditions": ["Differing Site Conditions", "Unforeseen Conditions"],
    "Schedule & Productivity": ["Owner-Caused Delay", "Acceleration", "Suspension of Work", "Disruption / Loss of Productivity"],
    "External Events": ["Force Majeure", "Change in Law", "Regulatory Change", "Third-Party Impact", "Excusable Event"],
    "Other": []
  };
  const legacyCategories = new Map([
    ["Owner Cause Delay", ["Schedule & Productivity", "Owner-Caused Delay"]],
    ["Owner Requested Change", ["Scope Changes", "Owner Requested Change"]],
    ["Force Majeure Event", ["External Events", "Force Majeure"]],
    ["Change in Law", ["External Events", "Change in Law"]],
    ["Excusable Event", ["External Events", "Excusable Event"]]
  ]);
  function upgradeCategories(state) {
    function upgrade(item) {
      const pair = legacyCategories.get(item?.pcoCategory);
      if (pair) [item.pcoCategory, item.pcoSubcategory] = pair;
    }
    upgrade(state.draft);
    for (const record of state.records) {
      upgrade(record);
      record.revisions?.forEach(upgrade);
    }
  }
  const projectSetup = setup => ({
    company: "", job: "", projectTitle: "", labor: [], equipment: [],
    // Older copies of the original job stored only its number.
    ...(setup?.job === "24005" ? { company: "12", projectTitle: "Rayburn Res II Early Works" } : {}),
    ...setup
  });
  const sharedFields = ["status", "sentDate", "sentTo", "preliminaryType", "preliminaryDate",
    "approvalDate", "approvedBy", "amendmentSentDate", "amendmentSentTo", "amendmentNumber", "executionDate", "amendmentReceipt"];
  const customerKey = number => clean(number) ? "#" + clean(number).toUpperCase() : "";
  const shared = (state, record) => state.customerOrders?.[customerKey(record.customerNumber)];
  const client = (state, record) => ({ ...record.clientLog, ...shared(state, record) });

  function linkCustomer(state, record, number, importing = false) {
    const key = customerKey(number);
    state.customerOrders ??= {};
    if (!key) {
      record.customerNumber = "";
      return;
    }
    const firstLink = !state.customerOrders[key];
    const target = state.customerOrders[key] ??= {};
    const local = record.clientLog || {};
    for (const field of sharedFields) {
      if (!Object.hasOwn(local, field)) continue;
      if (clean(local[field]) && clean(target[field]) && clean(target[field]) !== clean(local[field])) {
        throw new Error("Conflicting " + field + " for customer CO " + number + ". Resolve the values in Customer details first.");
      }
    }
    record.customerNumber = clean(number);
    for (const field of sharedFields) {
      if (!Object.hasOwn(local, field)) continue;
      if (!clean(target[field])) target[field] = local[field];
      delete local[field];
    }
    if ((firstLink || importing) && record.customerEvidence === "Signed change order" && record.customerDate && !Object.hasOwn(target, "approvalDate"))
      target.approvalDate = record.customerDate;
  }

  function normalize(state) {
    upgradeCategories(state);
    state.setup = projectSetup(state.setup);
    state.rfis ??= [];
    state.draft ??= {};
    const importing = !state.customerOrders;
    state.customerOrders ??= {};
    for (const record of state.records) {
      if (customerKey(record.customerNumber)) linkCustomer(state, record, record.customerNumber, importing);
    }
    return state;
  }

  function lineCost(group, row, setup) {
    const time = num(row.st) * num(row.stRate) + num(row.ot) * num(row.otRate);
    const sales = num(setup.localTax) + num(setup.stateTax);
    const tax = row.tax || "";
    if (group === "direct" || group === "indirect") return round(time + num(row.diem));
    if (group === "materials") {
      const chosen = row.tax ?? "Sales tax + material markup";
      const percent = (chosen.includes("Sales tax") ? sales : 0) + (chosen.toLowerCase().includes("material markup") ? num(setup.materialMarkup) : 0);
      return round(num(row.qty) * num(row.rate) * (1 + percent / 100));
    }
    if (group === "vendors") {
      const percent = row.type === "Fabricator" ? num(setup.fabricatorMarkup) : row.type === "Subcontract" ? num(setup.subcontractMarkup) : 0;
      return round(num(row.price) * (1 + percent / 100));
    }
    const chosen = tax || (group === "owned" ? "Equipment use tax" : "None");
    const percent = (chosen.includes("Sales tax") ? sales : 0) + (chosen.toLowerCase().includes("equipment use tax") ? num(setup.equipmentTax) : 0);
    return round(time * (1 + percent / 100));
  }
  return { projectSetup, pcoCategories, legacyCategories, upgradeCategories,
    customerKey, sharedFields, shared, client, linkCustomer, normalize, lineCost };
})();
if (typeof module !== "undefined") module.exports = TacoModel;

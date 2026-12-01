// services/marketing/marketingAreasService.js
//
// Marketing Performance, "Areas" view: every property's area numbers (Signal Terminal, government data only)
// side by side with our own results there (Meta spend, page visits, leads, registrations) for the last N days.
// No single "heat" score on purpose: home values update once a year and jobs/unemployment describe the local
// economy, not the housing market, so a combined rank would look more exact than it is (decided 2026-12-01).
//   getMarketingAreas({ days })  -> { upload, range, rows }
const { getPropertyFunnelDataset, clampDays } = require("../propertyFunnel/propertyFunnelService");
const { getAreaFacts } = require("../propertyFunnel/areaFactsService");
const { windowFor } = require("../propertyFunnel/buildDataset");

const pick = (facts, measure, level) => {
  const f = (facts || []).find((x) => x.measure === measure && (!level || x.level === level));
  return f ? { value: f.value, period: f.period, level: f.level, areaName: f.areaName, source: f.source, old: f.old } : null;
};

/** Joins the Property Funnel dataset with the area lookup. Pure, so it is easy to test. */
function combineAreaRows(dataset, areas) {
  const ours = new Map();
  for (const d of dataset.propertyDays || []) {
    const o = ours.get(d.propertyId) || { spend: 0, hasSpend: false, visits: 0, hasVisits: false, leads: 0, registrations: 0 };
    if (d.spend != null) { o.spend += Number(d.spend) || 0; o.hasSpend = true; }
    if (d.visits != null) { o.visits += Number(d.visits) || 0; o.hasVisits = true; }
    o.leads += Number(d.leads) || 0;
    o.registrations += Number(d.registrations) || 0;
    ours.set(d.propertyId, o);
  }
  return (dataset.properties || []).map((p) => {
    const a = areas[p.id] || null;
    const o = ours.get(p.id);
    const spend = o && o.hasSpend ? Math.round(o.spend * 100) / 100 : null;
    const leads = o ? o.leads : 0;
    return {
      id: p.id, address: p.address, city: p.city, state: p.state, status: p.status, saleDate: p.saleDate,
      area: a ? {
        matchedBy: a.matchedBy,
        homeValue: pick(a.facts, "home_value_change_1y_pct"),
        unemployment: pick(a.facts, "unemployment_rate"),
        unemploymentChange: pick(a.facts, "unemployment_rate_change_1y"),
        jobsCounty: pick(a.facts, "jobs_change_1y_pct", "county"),
        jobsMetro: pick(a.facts, "jobs_change_1y_pct", "metro"),
        hidden: (a.hidden || []).map((h) => h.measure),
      } : null,
      ours: {
        spend,
        visits: o && o.hasVisits ? o.visits : null,
        leads,
        registrations: o ? o.registrations : 0,
        // No paid spend there (organic leads only) = no cost per lead, not $0.
        costPerLead: spend != null && spend > 0 && leads > 0 ? Math.round((spend / leads) * 100) / 100 : null,
      },
    };
  });
}

async function getMarketingAreas({ days } = {}) {
  const d = clampDays(days || 30);
  const now = new Date();
  const [dataset, areas] = await Promise.all([getPropertyFunnelDataset({ days: d, now }), getAreaFacts()]);
  const { minDate, maxDate } = windowFor(d, now);
  return {
    upload: areas.upload,
    range: { days: d, from: minDate, to: maxDate },
    rows: combineAreaRows(dataset, areas.properties),
  };
}

module.exports = { getMarketingAreas, combineAreaRows };

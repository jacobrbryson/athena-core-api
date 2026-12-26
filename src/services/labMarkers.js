/**
 * The lab tests Athena can follow over time: what each is called on a report,
 * the unit it's kept in, and how to get there from the units labs print.
 *
 * `units` maps a printed unit to a factor, or to [toOurs, fromOurs] when a
 * factor won't do. `limits` are what a living person's report could plausibly
 * say, in our unit: outside them is a likely misread, which the person is
 * asked to confirm. They are NOT healthy ranges; those are printed on each
 * report and stored with the result.
 *
 * Adding a marker needs no migration. Never merge two that can't be compared:
 * Lp(a) by mass and by particle count have no sound conversion, and a direct
 * LDL isn't a calculated one.
 */

const GROUPS = { arteries: "Arteries", metabolism: "Metabolism", kidney: "Kidney", liver: "Liver", blood: "Blood", other: "Other" };

const CHOL = { "mg/dL": 1, "mmol/L": 38.67 };
const ENZYME = { "U/L": 1, "IU/L": 1 };
const PROTEIN = { "g/dL": 1, "g/L": 0.1 };
const ION = { "mmol/L": 1, "mEq/L": 1 };
const CELLS = { "K/uL": 1, "cells/uL": 0.001 };
const NONE = { "": 1 };

const M = (id, name, group, units, limits, aliases) => ({ id, name, group, unit: Object.keys(units)[0], units, limits, aliases });

const MARKERS = [
	M("apob", "ApoB", "arteries", { "mg/dL": 1, "g/L": 100 }, [20, 300], ["apo b", "apolipoprotein b", "apolipoprotein b 100", "apo b 100"]),
	M("lpa_nmol", "Lp(a), particles", "arteries", { "nmol/L": 1 }, [0, 900], ["lp a", "lpa", "lipoprotein a", "lipoprotein little a"]),
	M("lpa_mg", "Lp(a), mass", "arteries", { "mg/dL": 1 }, [0, 400], ["lp a", "lpa", "lipoprotein a", "lipoprotein little a"]),
	M("ldl", "LDL (calculated)", "arteries", CHOL, [10, 500], ["ldl", "ldl c", "ldl chol", "ldl cholesterol", "ldl calc", "ldl calculated", "ldl chol calc", "ldl chol calc nih", "ldl cholesterol calc", "ldl cholesterol calculated"]),
	M("ldl_direct", "LDL (direct)", "arteries", CHOL, [10, 500], ["ldl direct", "direct ldl", "ldl cholesterol direct", "ldl chol direct", "ldl c direct"]),
	M("hdl", "HDL", "arteries", CHOL, [5, 200], ["hdl c", "hdl chol", "hdl cholesterol"]),
	M("non_hdl", "Non-HDL cholesterol", "arteries", CHOL, [20, 600], ["non hdl", "non hdl chol", "non hdl c", "non hdl cholesterol calc"]),
	M("total_cholesterol", "Total cholesterol", "arteries", CHOL, [50, 700], ["chol", "cholesterol", "cholesterol total"]),
	M("triglycerides", "Triglycerides", "arteries", { "mg/dL": 1, "mmol/L": 88.57 }, [10, 3000], ["trig", "trigs", "triglyceride", "tg"]),
	M("vldl", "VLDL", "arteries", CHOL, [1, 200], ["vldl chol", "vldl cholesterol", "vldl cholesterol cal", "vldl cholesterol calc", "vldl calc"]),
	M("chol_hdl_ratio", "Cholesterol/HDL ratio", "arteries", NONE, [1, 25], ["chol hdl", "chol hdlc ratio", "chol hdl ratio", "cholesterol hdl", "t chol hdl ratio", "total chol hdl ratio"]),
	M("hs_crp", "hs-CRP", "arteries", { "mg/L": 1, "mg/dL": 10 }, [0, 300], ["hscrp", "crp high sensitivity", "c reactive protein cardiac", "high sensitivity crp", "c reactive protein high sensitivity"]),

	M("a1c", "A1c", "metabolism", { "%": 1, "mmol/mol": [(x) => 0.09148 * x + 2.152, (x) => (x - 2.152) / 0.09148] }, [3, 20], ["hba1c", "hemoglobin a1c", "hgb a1c", "hb a1c", "glycohemoglobin", "glycated hemoglobin"]),
	M("glucose", "Glucose", "metabolism", { "mg/dL": 1, "mmol/L": 18.016 }, [20, 800], ["gluc", "fasting glucose", "glucose fasting", "blood sugar", "fasting blood sugar"]),
	M("insulin", "Insulin", "metabolism", { "uIU/mL": 1, "mIU/L": 1, "uU/mL": 1 }, [0.1, 500], ["fasting insulin", "insulin fasting"]),
	M("uric_acid", "Uric acid", "metabolism", { "mg/dL": 1, "umol/L": 1 / 59.48 }, [0.5, 25], ["urate"]),

	M("creatinine", "Creatinine", "kidney", { "mg/dL": 1, "umol/L": 1 / 88.42 }, [0.1, 20], ["creat", "cr"]),
	M("egfr", "eGFR", "kidney", { "mL/min/1.73m2": 1, "mL/min": 1 }, [2, 200], ["gfr", "egfr ckd epi", "egfr ckd epi 2021", "estimated gfr", "gfr estimated"]),
	M("cystatin_c", "Cystatin C", "kidney", { "mg/L": 1 }, [0.2, 10], []),
	M("bun", "BUN", "kidney", { "mg/dL": 1, "mmol/L": 2.801 }, [1, 200], ["urea nitrogen", "blood urea nitrogen", "urea nitrogen bun"]),
	M("bun_creatinine_ratio", "BUN/creatinine ratio", "kidney", NONE, [1, 100], ["bun creat", "bun creatinine", "bun creat ratio"]),
	M("uacr", "Urine albumin/creatinine", "kidney", { "mg/g": 1, "mcg/mg": 1, "mg/mmol": 8.84 }, [0, 5000], ["uacr", "acr", "albumin creatinine ratio", "alb creat ratio", "microalbumin creatinine ratio", "albumin creatinine ratio urine", "urine albumin creatinine ratio"]),

	M("alt", "ALT", "liver", ENZYME, [1, 5000], ["sgpt", "alt sgpt", "alanine aminotransferase"]),
	M("ast", "AST", "liver", ENZYME, [1, 5000], ["sgot", "ast sgot", "aspartate aminotransferase"]),
	M("ggt", "GGT", "liver", ENZYME, [1, 5000], ["gamma gt", "gamma glutamyl transferase"]),
	M("alp", "ALP", "liver", ENZYME, [5, 3000], ["alk phos", "alkaline phosphatase"]),
	M("bilirubin", "Bilirubin", "liver", { "mg/dL": 1, "umol/L": 1 / 17.1 }, [0, 50], ["tbil", "t bili", "bilirubin total", "total bilirubin"]),
	M("albumin", "Albumin", "liver", PROTEIN, [1, 7], ["alb"]),
	M("total_protein", "Total protein", "liver", PROTEIN, [2, 15], ["tprotein", "protein total", "t protein", "tp"]),
	M("globulin", "Globulin", "liver", PROTEIN, [0.5, 10], ["globulin total", "globulin calc"]),
	M("ag_ratio", "Albumin/globulin ratio", "liver", NONE, [0.1, 6], ["a g", "a g ratio", "albumin globulin ratio"]),

	M("hemoglobin", "Hemoglobin", "blood", PROTEIN, [3, 25], ["hgb", "hb"]),
	M("hematocrit", "Hematocrit", "blood", { "%": 1, "L/L": 100 }, [10, 75], ["hct"]),
	M("wbc", "White blood cells", "blood", CELLS, [0.1, 500], ["wbc", "white blood cell count", "white blood cell", "wbc count"]),
	M("platelets", "Platelets", "blood", CELLS, [1, 3000], ["plt", "platelet count", "platelet"]),
	M("mcv", "MCV", "blood", { fL: 1 }, [40, 150], ["mean corpuscular volume"]),
	M("rdw", "RDW", "blood", { "%": 1 }, [5, 40], ["rdw cv"]),

	M("tsh", "TSH", "other", { "uIU/mL": 1, "mIU/L": 1, "uU/mL": 1, "mU/L": 1 }, [0, 200], ["thyroid stimulating hormone"]),
	M("free_t4", "Free T4", "other", { "ng/dL": 1, "pmol/L": 0.0777 }, [0.05, 15], ["t4 free", "ft4", "thyroxine free"]),
	M("vitamin_d", "Vitamin D", "other", { "ng/mL": 1, "nmol/L": 0.4006 }, [1, 300], ["vitamin d 25 hydroxy", "25 oh vitamin d", "vitamin d 25 oh", "25 hydroxyvitamin d", "vitamin d 25 oh total"]),
	M("b12", "Vitamin B12", "other", { "pg/mL": 1, "pmol/L": 1.355 }, [20, 10000], ["b12", "cobalamin"]),
	M("ferritin", "Ferritin", "other", { "ng/mL": 1, "ug/L": 1 }, [1, 20000], []),
	M("sodium", "Sodium", "other", ION, [90, 200], ["na"]),
	M("potassium", "Potassium", "other", ION, [1, 12], ["k"]),
	M("chloride", "Chloride", "other", ION, [50, 160], ["cl"]),
	M("co2", "CO2", "other", ION, [3, 60], ["carbon dioxide", "carbon dioxide total", "bicarbonate", "hco3"]),
	M("calcium", "Calcium", "other", { "mg/dL": 1, "mmol/L": 4.008 }, [3, 20], ["ca"]),
	M("testosterone", "Testosterone", "other", { "ng/dL": 1, "nmol/L": 28.84 }, [1, 5000], ["testosterone total", "total testosterone"]),
];

const BY_ID = new Map(MARKERS.map((m) => [m.id, m]));
const get = (id) => BY_ID.get(id) || null;

const normName = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/ (?:serum|plasma|blood)$/, "");
const NAMES = new Map();
for (const m of MARKERS) for (const n of new Set([m.name, ...m.aliases].map(normName))) NAMES.set(n, [...(NAMES.get(n) || []), m]);

/** "x10E3/uL", "10^9/L" and "thou/uL" are all K/uL; µ is u; case and spaces don't matter. */
const normUnit = (s) => {
	const u = String(s || "").replace(/[µμ]/g, "u").replace(/\s+/g, "").toLowerCase().replace(/²/g, "2").replace(/m\^2/g, "m2").replace(/^mcg\/l$/, "ug/l");
	if (/^(?:x?10(?:e|\^|\*)?3\/u?l|x?10(?:e|\^|\*)9\/l|thou(?:sand)?\/u?l|k\/(?:ul|mm3))$/.test(u)) return "k/ul";
	return u === "/ul" ? "cells/ul" : u;
};

/** The printed unit as the catalog writes it, or null when this marker can't be read in it. A ratio has none, whatever is printed. */
function unitFor(marker, printed) {
	if (marker.unit === "") return "";
	const wanted = normUnit(printed);
	return Object.keys(marker.units).find((u) => normUnit(u) === wanted) ?? null;
}

/** The marker a printed name means. Exact names only: "Albumin, Urine" is not albumin. The unit settles Lp(a). */
function match(name, unit) {
	const hits = NAMES.get(normName(name)) || [];
	if (hits.length < 2) return hits[0] || null;
	return hits.find((m) => unitFor(m, unit) !== null) || null;
}

const round = (n) => Math.round(n * 1e4) / 1e4;
/** A number in `unit` (one of the marker's own) to the unit we keep. */
function convert(marker, value, unit) {
	const how = marker.units[unit];
	return round(Array.isArray(how) ? how[0](value) : value * how);
}

const catalog = () => ({
	groups: Object.entries(GROUPS).map(([id, name]) => ({ id, name })),
	markers: MARKERS.map(({ id, name, group, unit, units }) => ({ id, name, group, unit, units: Object.keys(units) })),
});

module.exports = { MARKERS, GROUPS, get, match, unitFor, convert, catalog, normName };

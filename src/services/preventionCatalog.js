/**
 * What's on the prevention checklist: vaccines and screenings for a US adult
 * at ordinary risk, in fixed words. Never from a model.
 *
 * Checked 2026-12-26 against the US Preventive Services Task Force's A and B
 * list, the family physicians' (AAFP) 2026 adult vaccine schedule and
 * immunize.org's adult list; Lp(a) against the 2026 ACC/AHA dyslipidemia
 * guideline. The CDC's own adult schedule was changed and then put back by a
 * court during 2026, so where groups differ the item is `ask`. Recheck yearly.
 *
 * from/to: the ages it applies to (to is inclusive). every: months between.
 * once: having had it is enough. season: a yearly fall shot. ask: worth a
 * conversation, never shown as due. choices: the test they had sets when it's
 * next. auto: read from their own readings and labs, so nobody types it twice.
 */
const KINDS = { vaccine: "Vaccine", screening: "Screening" };

const ITEMS = [
	{ id: "flu", kind: "vaccine", name: "Flu shot", season: true, when: "Every fall", by: "American Academy of Family Physicians", why: "Flu is one of the likeliest ways to a severe illness in any given year. The shot makes a bad case less likely." },
	{ id: "tdap", kind: "vaccine", name: "Tetanus booster (Tdap or Td)", every: 120, when: "Every 10 years", by: "CDC", why: "Protects against tetanus and diphtheria. At least one should be Tdap, which adds whooping cough." },
	{ id: "hepb", kind: "vaccine", name: "Hepatitis B vaccine", from: 19, to: 59, once: true, when: "One series, 2 to 4 doses", by: "American Academy of Family Physicians", why: "Hepatitis B can scar the liver and cause liver cancer. Many adults never had the series as children." },
	{ id: "mmr", kind: "vaccine", name: "Measles, mumps and rubella (MMR)", bornFrom: 1957, once: true, when: "At least 1 dose if born in 1957 or later", by: "immunize.org", why: "Childhood doses count. A blood test can show immunity if the records are lost." },
	{ id: "hpv", kind: "vaccine", name: "HPV vaccine", to: 45, once: true, askFrom: 27, when: "Through age 26; by choice from 27 to 45", by: "immunize.org", why: "Prevents most cervical cancers and many throat and anal cancers. It helps less after 26, so it's a choice to make with your doctor." },
	{ id: "covid", kind: "vaccine", name: "COVID-19 vaccine", season: true, ask: true, when: "Advice differs", by: "Family physicians recommend it; others leave it to you and your doctor", why: "It lowers the chance of severe illness. How much you gain depends on your age and health." },
	{ id: "shingles", kind: "vaccine", name: "Shingles vaccine (Shingrix)", from: 50, once: true, when: "2 doses at 50", by: "CDC", why: "Shingles can leave nerve pain that lasts for months." },
	{ id: "pneumococcal", kind: "vaccine", name: "Pneumonia vaccine", from: 50, once: true, when: "At 50; earlier with some conditions", by: "CDC", why: "Pneumococcal pneumonia is a common cause of severe illness later in life." },
	{ id: "rsv", kind: "vaccine", name: "RSV vaccine", from: 50, once: true, askTo: 74, when: "Once at 75; from 50 with a higher risk", by: "immunize.org", why: "RSV can be as serious as flu in older adults." },

	{ id: "blood_pressure", kind: "screening", name: "Blood pressure check", every: 12, auto: "blood_pressure", when: "Every year", by: "US Preventive Services Task Force", why: "High blood pressure damages arteries for years without symptoms." },
	{ id: "cholesterol", kind: "screening", name: "Cholesterol test", every: 60, auto: "cholesterol", when: "At least every 5 years; sooner if it was high", by: "American Heart Association", why: "Artery disease builds with LDL over decades, so an early number gives you the most time." },
	{ id: "lpa", kind: "screening", name: "Lp(a) blood test", once: true, auto: "lpa", when: "Once", by: "American Heart Association", why: "An inherited artery risk an ordinary cholesterol test doesn't show. It barely changes, so once is enough." },
	{ id: "diabetes", kind: "screening", name: "Blood sugar test", from: 35, to: 70, every: 36, auto: "diabetes", when: "Every 3 years from 35 if you carry extra weight", by: "US Preventive Services Task Force", why: "Finds prediabetes while it can still be turned around." },
	{ id: "colon", kind: "screening", name: "Colon cancer screening", from: 45, to: 75, every: 12, when: "From 45 to 75", by: "US Preventive Services Task Force", why: "It finds growths before they turn into cancer. Ask about starting earlier if a parent, brother or sister had colon cancer.",
		choices: [{ id: "colonoscopy", name: "Colonoscopy", months: 120 }, { id: "stool_dna", name: "Stool DNA test (Cologuard)", months: 36 }, { id: "stool", name: "Yearly stool test (FIT)", months: 12 }] },
	{ id: "hepc", kind: "screening", name: "Hepatitis C blood test", from: 18, to: 79, once: true, when: "Once", by: "US Preventive Services Task Force", why: "It can damage the liver silently for years, and pills now cure it." },
	{ id: "hiv", kind: "screening", name: "HIV test", from: 15, to: 65, once: true, when: "At least once", by: "US Preventive Services Task Force", why: "Recommended for every adult once, whatever their risk." },
	{ id: "breast", kind: "screening", name: "Mammogram", who: "women", from: 40, to: 74, every: 24, when: "Every 2 years from 40 to 74", by: "US Preventive Services Task Force", why: "Finds breast cancer early, when it's easiest to treat." },
	{ id: "cervical", kind: "screening", name: "Cervical cancer screening", who: "women", from: 21, to: 65, every: 36, when: "Every 3 to 5 years from 21 to 65", by: "US Preventive Services Task Force", why: "Finds changes before they become cancer.",
		choices: [{ id: "pap", name: "Pap test", months: 36 }, { id: "hpv_test", name: "HPV test, alone or with a Pap (from 30)", months: 60 }] },
	{ id: "bone", kind: "screening", name: "Bone density scan", who: "women", from: 65, once: true, when: "At 65; earlier with a higher risk", by: "US Preventive Services Task Force", why: "Finds thinning bone before a fracture does." },
	{ id: "prostate", kind: "screening", name: "Prostate screening (PSA)", who: "men", from: 55, to: 69, every: 24, ask: true, when: "A choice from 55 to 69", by: "US Preventive Services Task Force", why: "It prevents some deaths, but also finds cancers that would never have caused harm. Ask earlier if prostate cancer runs in your family." },
	{ id: "aaa", kind: "screening", name: "Belly aorta ultrasound", who: "men", from: 65, to: 75, once: true, ask: true, when: "Once from 65 to 75, if you ever smoked", by: "US Preventive Services Task Force", why: "Finds a bulge in the main artery before it bursts." },
	{ id: "lung", kind: "screening", name: "Lung cancer scan", from: 50, to: 80, every: 12, ask: true, when: "Yearly from 50 to 80, after heavy smoking", by: "US Preventive Services Task Force", why: "Only for people who smoked about a pack a day for 20 years and still smoke or quit in the last 15." },
];
const BY_ID = new Map(ITEMS.map((i) => [i.id, i]));

module.exports = { KINDS, ITEMS, get: (id) => BY_ID.get(id) || null };

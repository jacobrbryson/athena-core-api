jest.mock("../helpers/db", () => ({ query: jest.fn() }));
jest.mock("./familyPeople", () => ({ overview: jest.fn() }));
jest.mock("./community", () => ({ contactsFor: jest.fn() }));

const pool = require("../helpers/db");
const familyPeople = require("./familyPeople");
const community = require("./community");
const birthdays = require("./birthdays");

const NOW = new Date("2026-11-29T00:45:00Z"); // still Nov 28 in New York
const ask = (query) => birthdays.buildContext(1, { query, timeZone: "America/New_York", now: NOW });

beforeEach(() => {
	jest.clearAllMocks();
	pool.query.mockImplementation(async (sql) => (/FROM profile/.test(sql) ? [[{ birthday: "1985-04-02" }]] : [[{ uuid: "f1", memory_key: "aunt missy" }]]));
	familyPeople.overview.mockResolvedValue({
		children: [{ name: "Sam Rivers", birthday: "2016-03-09" }, { name: "Lee Rivers", birthday: null }],
		links: [{ factUuid: "f1", contactId: "9", name: "Melissa Poe", card: { birthday: "--12-01" } }],
	});
	community.contactsFor.mockResolvedValue([
		{ contactId: "9", name: "Melissa Poe", birthday: "--12-01", nicknames: [] },
		{ contactId: "10", name: "Dana Cole", birthday: "1990-07-04", nicknames: [] },
		{ contactId: "11", name: "Kit Vale", birthday: "--12-24", nicknames: [] },
		{ contactId: "12", name: "No Date", birthday: null, nicknames: [] },
	]);
});

test("theirs, the children's and linked people's, counted from their own day", async () => {
	const block = await ask("Sam");
	expect(block).toContain("today is 2026-11-28");
	expect(block).toMatch(/Them .*: April 2, 1985 \(next: in \d+ days, turning 42\)/);
	expect(block).toMatch(/Sam Rivers .*: March 9, 2016 \(next: in 101 days, turning 11\)/);
	expect(block).toMatch(/Lee Rivers .*: no birthday saved/);
	expect(block).toMatch(/Melissa Poe \(known as aunt missy\): December 1 \(next: in 3 days\)/);
	expect(block).not.toContain("Dana Cole");
});

test("a contact by name, possessive and all; with no name, only those coming up", async () => {
	expect(await ask("Dana's")).toMatch(/Dana Cole \(Google Contacts\): July 4, 1990/);
	const soon = await ask("");
	expect(soon).toContain("Kit Vale");
	expect(soon).not.toContain("Dana Cole");
	expect(soon.match(/Melissa Poe/g)).toHaveLength(1);
});

test("contacts unlinked or unreadable: says which, and the family's are still there", async () => {
	community.contactsFor.mockResolvedValue(null);
	expect(await ask("")).toContain("isn't linked");
	community.contactsFor.mockRejectedValue(new Error("down"));
	const block = await ask("");
	expect(block).toContain("couldn't be read");
	expect(block).toContain("Sam Rivers");
});

test("today, tomorrow, and text that isn't a date", () => {
	expect(birthdays.describe("--11-28", "2026-11-28").text).toContain("next: today");
	expect(birthdays.describe("2000-11-29", "2026-11-28").text).toContain("next: tomorrow, turning 26");
	expect(birthdays.describe("sometime in May", "2026-11-28")).toBeNull();
});

test("a child who is also a linked contact is listed once, from their profile", async () => {
	familyPeople.overview.mockResolvedValue({
		children: [{ name: "Sam Rivers", birthday: "2016-03-09" }],
		links: [{ factUuid: "f1", contactId: "13", name: "Sam Rivers", card: { birthday: null } }],
	});
	const block = await ask("Sam");
	expect(block.match(/Sam Rivers/g)).toHaveLength(1);
	expect(block).not.toContain("Sam Rivers: no birthday saved");
});

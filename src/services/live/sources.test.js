jest.mock("../connectors/context", () => ({ linkedProviders: jest.fn(async () => new Set()), buildContext: jest.fn(async () => null) }));
jest.mock("../guardianMissions", () => ({ parentActor: jest.fn(async () => null) }));
jest.mock("../eufyBridge", () => ({ allowed: jest.fn(() => false), configured: () => false }));
jest.mock("../provisions", () => ({ summary: jest.fn(async () => ({ pantry: [{ name: "Eggs", photo: "data:image/png;base64,AAAA", uuid: "x" }] })) }));
jest.mock("../familyPeople", () => ({ overview: jest.fn(async () => ({ children: [{ uuid: "c-1", name: "Skylar Bryson" }], links: [] })) }));
jest.mock("../personPage", () => ({ read: jest.fn(async (_p, key) => ({ name: key, grade: 6 })) }));

const sources = require("./sources");
const eufy = require("../eufyBridge");
const personPage = require("../personPage");

describe("compact", () => {
	test("drops pictures, links and ids, clips long text, cuts long lists", () => {
		const out = sources.compact({
			title: "x".repeat(500),
			photo: "data:image/png;base64,AAAA",
			imageUrl: "https://example.com/a.png",
			uuid: "abc",
			items: Array.from({ length: 20 }, (_, i) => i),
		});
		expect(out.photo).toBeUndefined();
		expect(out.imageUrl).toBeUndefined();
		expect(out.uuid).toBeUndefined();
		expect(out.title.length).toBeLessThan(410);
		expect(out.items).toHaveLength(16);
		expect(out.items[15]).toBe("…and 5 more");
	});
});

describe("available", () => {
	test("security and missions only for who the app shows them to", async () => {
		expect(await sources.available(7)).not.toEqual(expect.arrayContaining(["security"]));
		expect(await sources.available(7)).not.toContain("missions");
		eufy.allowed.mockReturnValue(true);
		expect(await sources.available(7)).toContain("security");
	});
});

describe("fetch", () => {
	test("reads each asked source once, as data with no pictures", async () => {
		const blocks = await sources.fetch(7, [{ source: "provisions" }, { source: "provisions" }, { source: "nope" }]);
		expect(blocks).toHaveLength(1);
		expect(blocks[0]).toContain("Eggs");
		expect(blocks[0]).not.toContain("base64");
	});

	test("people with a name opens that person's page", async () => {
		const [block] = await sources.fetch(7, [{ source: "people", query: "Sky" }]);
		expect(personPage.read).toHaveBeenCalledWith(7, "child:c-1");
		expect(block).toContain("grade");
	});
});

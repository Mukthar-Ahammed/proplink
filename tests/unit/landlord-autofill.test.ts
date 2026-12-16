import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/services/ai/listingAssistant", () => ({ draftListingWithAi: vi.fn() }));

import { Role } from "@/generated/prisma/enums";
import { draftListingWithAi } from "@/services/ai/listingAssistant";
import {
  containsAddressDetails,
  removeAddressDetails,
  streetName,
  templateText,
  writeListingText,
  type AutofillAnswers,
} from "@/services/landlord/autofill";

const mockAi = vi.mocked(draftListingWithAi);
const ACTOR = { profileId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", role: Role.LANDLORD };
const ANSWERS: AutofillAnswers = {
  propertyKind: "PROPERTY",
  propertyType: "Semi-detached house",
  conditionTags: ["DAMP", "KITCHEN_BATHROOM"],
  conditionNote: "Boiler broken.",
  desiredOutcome: "DEVELOPMENT_JV",
  landAreaSqm: null,
  town: "Leeds",
  postcode: "LS6 2AB",
  addressLine1: "Flat 3, 12a Mill Lane",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("address detection (OD-36)", () => {
  it("finds the street behind house and flat numbers", () => {
    expect(streetName("12 Mill Lane")).toBe("Mill Lane");
    expect(streetName("Flat 3, 12a Mill Lane")).toBe("Mill Lane");
    expect(streetName("14-16 High Street")).toBe("High Street");
    expect(streetName("1 A")).toBeNull();
    expect(streetName(null)).toBeNull();
  });

  it("spots the full postcode or the street, but allows the district", () => {
    const address = { addressLine1: "12 Mill Lane" };
    expect(containsAddressDetails("Near LS6 2AB", address)).toBe(true);
    expect(containsAddressDetails("near ls62ab", address)).toBe(true);
    expect(containsAddressDetails("Off mill lane", address)).toBe(true);
    expect(containsAddressDetails("A house in Leeds (LS6)", address)).toBe(false);
    expect(containsAddressDetails("Millstone grit walls", address)).toBe(false);
    expect(containsAddressDetails(null, address)).toBe(false);
  });

  it("strips them from generated text and tidies the gaps", () => {
    expect(
      removeAddressDetails("A house on Mill Lane, LS6 2AB, in Leeds.", {
        addressLine1: "12 Mill Lane",
      }),
    ).toBe("A house, in Leeds.");
  });
});

describe("templateText", () => {
  it("writes a title, description, defects and work from the answers", () => {
    const text = templateText(ANSWERS);
    expect(text.title).toBe("Semi-detached house in Leeds");
    expect(text.description).toContain("A semi-detached house in Leeds (LS6)");
    expect(text.description).toContain(
      "damp or mould; kitchen or bathroom needs replacing",
    );
    expect(text.description).toContain("Owner's note: Boiler broken.");
    expect(text.description).toContain("development joint venture");
    expect(text.defects).toBe("There is damp or mould.");
    expect(text.requiredWork).toBe("Damp treatment. A new kitchen or bathroom.");
  });

  it("never comes back empty", () => {
    const text = templateText({
      ...ANSWERS,
      propertyType: null,
      conditionTags: [],
      conditionNote: null,
      desiredOutcome: null,
      town: null,
      postcode: null,
    });
    expect(text.title.length).toBeGreaterThanOrEqual(3);
    expect(text.description.length).toBeGreaterThan(20);
    expect(text.defects).toBeNull();
  });

  it("describes land and its area", () => {
    const text = templateText({
      ...ANSWERS,
      propertyKind: "LAND",
      propertyType: "Building plot",
      landAreaSqm: 1200,
    });
    expect(text.title).toBe("Building plot in Leeds");
    expect(text.description).toContain("about 1,200 square metres");
  });
});

describe("writeListingText", () => {
  it("uses the AI draft when it works, with the template title", async () => {
    mockAi.mockResolvedValueOnce({
      ok: true,
      draft: { description: "A tidy description.", defects: "", requiredWork: "Paint." },
    });
    const text = await writeListingText(ACTOR, ANSWERS);
    expect(text).toMatchObject({
      textSource: "AI",
      title: "Semi-detached house in Leeds",
      description: "A tidy description.",
      defects: "There is damp or mould.",
      requiredWork: "Paint.",
    });
  });

  it("sends the AI the area only, never the street or full postcode", async () => {
    mockAi.mockResolvedValueOnce({ ok: false, reason: "disabled", error: "off" });
    await writeListingText(ACTOR, ANSWERS);
    const input = mockAi.mock.calls[0][1];
    expect(input.location).toBe("Leeds (LS6)");
    expect(JSON.stringify(input)).not.toMatch(/Mill Lane|2AB|12a/);
  });

  it.each([
    [
      "is switched off",
      () => mockAi.mockResolvedValueOnce({ ok: false, reason: "disabled", error: "" }),
    ],
    [
      "is over budget",
      () => mockAi.mockResolvedValueOnce({ ok: false, reason: "budget", error: "" }),
    ],
    ["throws", () => mockAi.mockRejectedValueOnce(new Error("boom"))],
    [
      "returns an empty description",
      () =>
        mockAi.mockResolvedValueOnce({
          ok: true,
          draft: { description: "  ", defects: "", requiredWork: "" },
        }),
    ],
  ])("falls back to the template when the AI %s", async (_label, arrange) => {
    arrange();
    const text = await writeListingText(ACTOR, ANSWERS);
    expect(text.textSource).toBe("TEMPLATE");
    expect(text.description).toContain("Leeds (LS6)");
  });

  it("falls back to the template when the AI is too slow", async () => {
    mockAi.mockReturnValueOnce(new Promise(() => {}));
    const text = await writeListingText(ACTOR, ANSWERS, { waitMs: 10 });
    expect(text.textSource).toBe("TEMPLATE");
  });

  it("removes any address the AI writes anyway", async () => {
    mockAi.mockResolvedValueOnce({
      ok: true,
      draft: {
        description: "Lovely home at 12a Mill Lane, LS6 2AB.",
        defects: "Mill Lane frontage is damp.",
        requiredWork: "",
      },
    });
    const text = await writeListingText(ACTOR, ANSWERS);
    expect(JSON.stringify(text)).not.toMatch(/Mill Lane|LS6 2AB/i);
  });
});

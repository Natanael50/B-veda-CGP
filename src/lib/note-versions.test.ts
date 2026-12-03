import { describe, expect, test } from "bun:test";
import { hasVersionableNoteChange, nextNoteVersionNumber, toNoteVersionData } from "@/lib/note-versions";

const note = { id: "note-1", userId: "user-1", title: "Plan", content: "Borrador", tags: "[\"proyecto\"]" };

describe("note versions", () => {
  test("captures the prior snapshot shape without unrelated fields", () => {
    expect(toNoteVersionData(note)).toEqual({
      noteId: "note-1",
      userId: "user-1",
      title: "Plan",
      content: "Borrador",
      tags: "[\"proyecto\"]",
    });
  });

  test("only title, content, or tags changes create a version", () => {
    expect(hasVersionableNoteChange(note, { title: "Otro título" })).toBe(true);
    expect(hasVersionableNoteChange(note, { content: "Nueva idea" })).toBe(true);
    expect(hasVersionableNoteChange(note, { tags: "[]" })).toBe(true);
    expect(hasVersionableNoteChange(note, { title: "Plan", content: "Borrador" })).toBe(false);
    expect(hasVersionableNoteChange(note, {})).toBe(false);
  });

  test("assigns strictly increasing per-note version numbers", () => {
    expect(nextNoteVersionNumber(undefined)).toBe(1);
    expect(nextNoteVersionNumber(1)).toBe(2);
    expect(nextNoteVersionNumber(27)).toBe(28);
    expect(() => nextNoteVersionNumber(2_147_483_647)).toThrow("note_version_sequence_limit");
  });
});

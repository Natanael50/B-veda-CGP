import { describe, expect, test } from "bun:test";
import { createNoteDraft, createNotePayload, NOTE_TEMPLATES } from "./note-templates";

describe("plantillas de notas", () => {
  test("selecciona cada plantilla y prepara su borrador sin guardarlo", () => {
    expect(NOTE_TEMPLATES.map(({ id }) => id)).toEqual(["project", "inventory", "log"]);
    for (const template of NOTE_TEMPLATES) {
      const draft = createNoteDraft(template.id);
      expect(draft.templateId).toBe(template.id);
      expect(draft.title).toBe(template.noteTitle);
      expect(draft.content).toContain(template.content.split("\n")[0]);
    }
  });

  test("crea un payload normal únicamente a partir del borrador confirmado", () => {
    const draft = createNoteDraft("project");
    const payload = createNotePayload({
      ...draft,
      title: "  Proyecto editado  ",
      content: "Objetivo y siguiente paso editados",
    });

    expect(payload).toEqual({ title: "Proyecto editado", content: "Objetivo y siguiente paso editados" });
    expect(payload).not.toHaveProperty("templateId");
    expect(payload).not.toHaveProperty("id");
    expect(payload).not.toHaveProperty("pin");
  });

  test("cancelar reinicia el borrador y no deja datos que puedan enviarse como nota", () => {
    const editedDraft = { ...createNoteDraft("inventory"), title: "Mi inventario", content: "Artículo editado" };
    expect(createNotePayload(editedDraft)).not.toBeNull();

    const canceledDraft = createNoteDraft();
    expect(canceledDraft).toEqual({ templateId: null, title: "", content: "" });
    expect(createNotePayload(canceledDraft)).toBeNull();
  });

  test("el borrador no modifica ni expone campos de una nota protegida existente", () => {
    const protectedNote = Object.freeze({
      id: "nota-protegida",
      title: "Nota privada",
      content: "",
      hasPin: true,
      pinHash: "hash-no-exportable",
      tags: "[]",
    });
    const before = { ...protectedNote };

    const draft = createNoteDraft("log");
    const payload = createNotePayload(draft);

    expect(protectedNote).toEqual(before);
    expect(payload).not.toHaveProperty("id");
    expect(payload).not.toHaveProperty("hasPin");
    expect(payload).not.toHaveProperty("pinHash");
    expect(payload).not.toHaveProperty("content", protectedNote.content);
  });
});

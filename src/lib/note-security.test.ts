import { describe, expect, test } from "bun:test";
import { toNoteListDto, toUnlockedNoteDto } from "./note-security";

describe("DTO de notas protegidas", () => {
  const note = { id: "n1", title: "Privada", content: "secreto", pinHash: "hash" };

  test("oculta contenido en el DTO de listado", () => {
    expect(toNoteListDto(note)).toEqual({ id: "n1", title: "Privada", content: "", hasPin: true });
  });

  test("conserva contenido en el DTO entregado tras verificar el PIN", () => {
    expect(toUnlockedNoteDto(note)).toEqual({ id: "n1", title: "Privada", content: "secreto", hasPin: true });
  });
});

export const NOTE_TEMPLATES = [
  {
    id: "project",
    title: "Nota de proyecto",
    description: "Objetivo, pendientes y próximos pasos.",
    noteTitle: "Proyecto",
    content: [
      "Objetivo",
      "Describe aquí el propósito del proyecto.",
      "",
      "Pendientes",
      "- [ ] Primera tarea",
      "",
      "Decisiones",
      "- ",
      "",
      "Siguiente paso",
      "- ",
    ].join("\n"),
  },
  {
    id: "inventory",
    title: "Inventario",
    description: "Lista artículos, cantidades y ubicación.",
    noteTitle: "Inventario",
    content: [
      "Artículo | Cantidad | Ubicación | Estado",
      "--- | ---: | --- | ---",
      "Artículo 1 | 1 | | Pendiente de revisar",
      "",
      "Notas",
      "- ",
    ].join("\n"),
  },
  {
    id: "log",
    title: "Registro",
    description: "Anota una entrada y su seguimiento.",
    noteTitle: "Registro",
    content: [
      "Fecha",
      "AAAA-MM-DD",
      "",
      "Entrada",
      "Describe lo ocurrido o lo que quieres recordar.",
      "",
      "Seguimiento",
      "- ",
    ].join("\n"),
  },
] as const;

export type NoteTemplateId = (typeof NOTE_TEMPLATES)[number]["id"];
export type NoteDraft = {
  templateId: NoteTemplateId | null;
  title: string;
  content: string;
};
export type NewNotePayload = { title: string; content: string };

export function createNoteDraft(templateId: NoteTemplateId | null = null): NoteDraft {
  if (templateId === null) return { templateId: null, title: "", content: "" };
  const template = NOTE_TEMPLATES.find((item) => item.id === templateId);
  if (!template) return { templateId: null, title: "", content: "" };
  return { templateId: template.id, title: template.noteTitle, content: template.content };
}

export function createNotePayload(draft: Pick<NoteDraft, "title" | "content">): NewNotePayload | null {
  const title = draft.title.trim();
  if (!title) return null;
  return { title: title.slice(0, 140), content: draft.content.slice(0, 200_000) };
}

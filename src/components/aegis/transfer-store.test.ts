import { describe, expect, test } from "bun:test";
import { useTransferStore } from "./transfer-store";

describe("transfer store con imágenes transformadas", () => {
  test("conserva la ruta de carpeta validada del archivo original al encolar otra File", () => {
    const originalItems = useTransferStore.getState().items;
    useTransferStore.setState({ items: [] });
    try {
      const optimized = new File([new Uint8Array([1, 2])], "foto.webp", { type: "image/webp" });
      const [id] = useTransferStore.getState().addTransfers(
        [optimized],
        { folderId: null, vaultId: null },
        ["Viaje/2026"],
      );
      const queued = useTransferStore.getState().items.find((item) => item.id === id);
      expect(queued?.file).toBe(optimized);
      expect(queued?.name).toBe("foto.webp");
      expect(queued?.folderPath).toBe("Viaje/2026");
      expect(queued?.size).toBe(2);
    } finally {
      useTransferStore.setState({ items: originalItems });
    }
  });
});

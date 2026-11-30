"use client";

import { useState } from "react";
import { ArrowUpRight, CopyCheck, FolderOpen, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, showErrorToast } from "../api-client";
import { FileIcon, SectionTitle } from "../ui-shared";
import { formatBytes } from "@/lib/aegis";
import { useAegis } from "../store";

type DuplicateFile = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  category: string;
  folderId: string | null;
  folderPath: string;
  location: string;
  createdAt: string;
  updatedAt: string;
};

type DuplicateGroup = { id: string; files: DuplicateFile[] };
type DuplicateReviewResult = {
  groups: DuplicateGroup[];
  scannedCandidateFiles: number;
  scanLimited: boolean;
};

export default function DuplicateReviewView() {
  const { setView, setActiveVault, navigateToFile } = useAegis();
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [scannedCandidateFiles, setScannedCandidateFiles] = useState(0);
  const [scanLimited, setScanLimited] = useState(false);
  const [scanning, setScanning] = useState(false);

  async function scan() {
    if (scanning) return;
    setScanning(true);
    try {
      const result = await api<DuplicateReviewResult>("/api/files/duplicate-review");
      setGroups(result.groups);
      setScannedCandidateFiles(result.scannedCandidateFiles);
      setScanLimited(result.scanLimited);
    } catch (error) {
      showErrorToast(error);
    } finally {
      setScanning(false);
    }
  }

  function openLocation(file: DuplicateFile) {
    setActiveVault(null);
    navigateToFile({ fileId: file.id, folderId: file.folderId });
    setView("files");
  }

  const duplicateFileCount = groups?.reduce((sum, group) => sum + group.files.length, 0) ?? 0;

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Revisión de duplicados"
        subtitle="Compara los archivos que tienen el mismo contenido verificado."
        right={(
          <Button onClick={scan} disabled={scanning} className="min-h-10 rounded-xl" style={{ background: "var(--av-accent)" }}>
            {scanning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : groups === null ? <CopyCheck className="mr-2 h-4 w-4" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            {scanning ? "Revisando archivos…" : groups === null ? "Buscar duplicados" : "Analizar de nuevo"}
          </Button>
        )}
      />

      <section className="av-card flex items-start gap-3" aria-label="Privacidad del análisis">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <ShieldCheck className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Solo coincidencias comprobadas</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Se compara el contenido actual con la huella confiable creada al subir cada archivo. No se muestran las huellas y se omiten archivos vencidos, eliminados, modificados o dentro de bóvedas bloqueadas.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">Este centro solo ayuda a comparar y abrir ubicaciones; no borra ni mueve archivos.</p>
        </div>
      </section>

      {scanning && (
        <div className="rounded-xl border bg-card px-4 py-5 text-sm text-muted-foreground" role="status" aria-live="polite">
          Se está leyendo el contenido de los archivos candidatos. Los archivos grandes pueden tardar un poco.
        </div>
      )}

      {groups === null && !scanning && (
        <div className="rounded-2xl border border-dashed bg-card px-6 py-12 text-center">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-primary/10 text-primary">
            <CopyCheck className="h-7 w-7" />
          </div>
          <h2 className="mt-4 text-base font-semibold">Encuentra copias sin arriesgar tus archivos</h2>
          <p className="mx-auto mt-1 max-w-lg text-sm text-muted-foreground">
            Al iniciar el análisis, el servidor verificará el contenido actual de los archivos candidatos. Nada se cambiará automáticamente.
          </p>
          <Button onClick={scan} className="mt-5 min-h-11 rounded-xl" style={{ background: "var(--av-accent)" }}>
            <CopyCheck className="mr-2 h-4 w-4" /> Buscar duplicados
          </Button>
        </div>
      )}

      {groups !== null && !scanning && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3" role="status">
            <p className="text-sm font-medium">
              {groups.length
                ? `${groups.length} grupo${groups.length === 1 ? "" : "s"} · ${duplicateFileCount} archivos verificados`
                : "No se encontraron duplicados verificados"}
            </p>
            <p className="text-xs text-muted-foreground">Candidatos revisados: {scannedCandidateFiles}</p>
          </div>

          {scanLimited && (
            <div className="rounded-xl border border-amber-300/70 bg-amber-50/70 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/20 dark:text-amber-200" role="status">
              El análisis alcanzó un límite de seguridad y el resultado podría ser parcial. Puedes volver a intentarlo más tarde.
            </div>
          )}

          {groups.length === 0 ? (
            <div className="rounded-2xl border bg-card px-6 py-10 text-center">
              <p className="text-sm text-muted-foreground">No hay grupos con dos o más archivos cuyo contenido actual coincida con una huella confiable.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {groups.map((group, groupIndex) => (
                <section key={group.id} className="overflow-hidden rounded-2xl border bg-card" aria-label={`Grupo de duplicados ${groupIndex + 1}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-3">
                    <div className="flex items-center gap-2">
                      <CopyCheck className="h-4 w-4 text-primary" />
                      <h2 className="text-sm font-semibold">Coincidencia verificada {groupIndex + 1}</h2>
                    </div>
                    <span className="rounded-full border bg-background px-2.5 py-1 text-xs text-muted-foreground">
                      {group.files.length} archivos · {formatBytes(group.files.reduce((sum, file) => sum + file.size, 0))} en total
                    </span>
                  </div>
                  <div className="grid gap-3 p-3 sm:grid-cols-2">
                    {group.files.map((file, fileIndex) => (
                      <article key={file.id} className="flex min-w-0 flex-col rounded-xl border p-3.5">
                        <div className="flex min-w-0 items-start gap-3">
                          <FileIcon category={file.category} size={24} className="mt-0.5 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <p className="break-words text-sm font-semibold" title={file.name}>{file.name}</p>
                            <p className="mt-1 text-xs text-muted-foreground">{formatBytes(file.size)} · {file.mimeType || "Tipo desconocido"}</p>
                          </div>
                        </div>
                        <div className="mt-3 rounded-lg bg-muted/40 px-3 py-2">
                          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Ubicación · elemento {fileIndex + 1}</p>
                          <p className="mt-1 break-words text-xs">{file.location}</p>
                        </div>
                        <Button type="button" variant="outline" className="mt-3 min-h-10 w-full justify-center" onClick={() => openLocation(file)}>
                          <FolderOpen className="mr-2 h-4 w-4" /> Abrir ubicación <ArrowUpRight className="ml-1 h-3.5 w-3.5" />
                        </Button>
                      </article>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

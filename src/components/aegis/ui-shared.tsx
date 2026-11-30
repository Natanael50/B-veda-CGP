"use client";

/* Componentes UI compartidos de AEGIS VAULT */
import { FILE_CATEGORIES } from "@/lib/aegis";
import {
  FileText, FileImage, FileVideo, FileAudio, FileArchive, FileSpreadsheet,
  Presentation, FileCode, File, FileType2, Music, Film, Image as ImageIcon,
  Inbox, SearchX, Lock, CloudOff,
} from "lucide-react";

export function FileIcon({ category, size = 20, className = "" }: { category: string; size?: number; className?: string }) {
  const cat = FILE_CATEGORIES[category] ?? FILE_CATEGORIES.otros;
  const color = cat.color;
  const style = { width: size, height: size };
  switch (category) {
    case "pdf": return <FileType2 {...style} className={className} style={{ color }} />;
    case "imagen": return <FileImage {...style} className={className} style={{ color }} />;
    case "video": return <FileVideo {...style} className={className} style={{ color }} />;
    case "audio": return <FileAudio {...style} className={className} style={{ color }} />;
    case "comprimido": return <FileArchive {...style} className={className} style={{ color }} />;
    case "hoja_calculo": return <FileSpreadsheet {...style} className={className} style={{ color }} />;
    case "presentacion": return <Presentation {...style} className={className} style={{ color }} />;
    case "texto": return <FileCode {...style} className={className} style={{ color }} />;
    case "documento": return <FileText {...style} className={className} style={{ color }} />;
    default: return <File {...style} className={className} style={{ color }} />;
  }
}

export function MediaIcon({ category, size = 20 }: { category: string; size?: number }) {
  const style = { width: size, height: size };
  if (category === "video") return <Film {...style} style={{ color: FILE_CATEGORIES.video.color }} />;
  return <ImageIcon {...style} style={{ color: FILE_CATEGORIES.imagen.color }} />;
}

export function EmptyState({ icon = "inbox", title, subtitle, action }: { icon?: "inbox" | "search" | "lock" | "offline"; title: string; subtitle?: string; action?: React.ReactNode }) {
  const Icon = icon === "search" ? SearchX : icon === "lock" ? Lock : icon === "offline" ? CloudOff : Inbox;
  return (
    <div className="flex flex-col items-center justify-center py-14 px-6 text-center av-fade-up">
      <div className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4" style={{ background: "color-mix(in srgb, var(--av-primary) 10%, transparent)" }}>
        <Icon className="w-7 h-7" style={{ color: "var(--av-primary)" }} />
      </div>
      <h3 className="font-semibold text-base">{title}</h3>
      {subtitle ? <p className="text-sm text-muted-foreground mt-1 max-w-sm">{subtitle}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function SkeletonList({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-14 rounded-xl bg-muted/60 animate-pulse" style={{ animationDelay: `${i * 60}ms` }} />
      ))}
    </div>
  );
}

export function AvatarInitials({ name, color, size = 36 }: { name: string; color: string; size?: number }) {
  const initials = name.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("");
  return (
    <div
      className="rounded-full flex items-center justify-center font-semibold text-white shrink-0"
      style={{ width: size, height: size, background: color, fontSize: size * 0.4 }}
      aria-label={`Avatar de ${name}`}
    >
      {initials || "?"}
    </div>
  );
}

export function SectionTitle({ title, subtitle, right }: { title: string; subtitle?: string; right?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold tracking-tight">{title}</h1>
        {subtitle ? <p className="text-sm text-muted-foreground mt-1">{subtitle}</p> : null}
      </div>
      {right ? <div className="flex flex-wrap items-center gap-2">{right}</div> : null}
    </div>
  );
}

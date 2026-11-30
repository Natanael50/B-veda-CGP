"use client";

/* Centro de ayuda: guías, tutoriales y preguntas frecuentes */
import { useState } from "react";
import { SectionTitle } from "../ui-shared";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { useAegis } from "../store";
import { BookOpen, ShieldCheck, Share2, KeyRound, FolderOpen, Palette, Lock } from "lucide-react";

const GUIDES = [
  { icon: FolderOpen, title: "Sube archivos o una carpeta completa", steps: ["Pulsa 'Subir' y elige archivos o 'Elegir carpeta completa' en un navegador compatible", "La estructura de subcarpetas se conserva dentro del destino seleccionado", "Sigue el progreso, pausa o reanuda cada archivo desde el Centro de transferencias"] },
  { icon: BookOpen, title: "Crea tu primera bóveda", steps: ["Ve a Bóvedas en el menú lateral", "Pulsa 'Nueva bóveda' y elige nombre, icono y color", "Opcionalmente define un PIN para bloquearla"] },
  { icon: Share2, title: "Comparte con un código de invitación", steps: ["En Mis archivos, pulsa el menú ⋮ de un archivo o carpeta", "Elige 'Compartir / invitación' y el permiso (lectura o edición)", "Comparte el código AEGIS-XXXX-XXXX; caduca según lo configurado"] },
  { icon: KeyRound, title: "Guarda una contraseña cifrada", steps: ["Ve a Contraseñas y confirma tu identidad una vez por dispositivo", "Añade una credencial: se cifra con AES-256-GCM en tu dispositivo", "Usa el generador para crear contraseñas fuertes"] },
  { icon: Palette, title: "Personaliza la apariencia", steps: ["Ajustes → Apariencia", "Elige entre 6 temas, cambia el acento, densidad y tamaño de letra", "Exporta tu tema para usarlo en otro dispositivo"] },
  { icon: ShieldCheck, title: "Refuerza tu seguridad", steps: ["Ajustes → Seguridad: activa 2FA con tu app autenticadora", "Genera tu frase de recuperación de 12 palabras y guárdala offline", "Revisa sesiones activas en el Centro de seguridad"] },
];

const FAQ = [
  { q: "¿El servidor puede ver mis contraseñas?", a: "No. Las contraseñas de credenciales se cifran en tu dispositivo con AES-256-GCM usando una clave derivada de tu contraseña (PBKDF2, 150.000 iteraciones). El servidor solo almacena el texto cifrado." },
  { q: "¿Qué pasa si pierdo mi contraseña?", a: "Usa tu frase de recuperación de 12 palabras. Si no la generaste o la perdiste, podrás crear una nueva, pero los datos cifrados con la clave anterior no podrán descifrarse." },
  { q: "¿Qué puede hacer quien recibe un código de invitación?", a: "Acceder únicamente al archivo o carpeta compartida — a nada más de tu cuenta — con el permiso que elegiste (solo lectura o edición) y solo hasta la fecha de caducidad. Puedes revocar el código en cualquier momento desde Compartidos." },
  { q: "¿Dónde se guardan mis archivos?", a: "En el almacenamiento del servidor de AEGIS VAULT, separados por usuario y con validación de permisos en cada descarga. Tu plan gratuito incluye 5 GB." },
  { q: "¿Cómo funciona el bloqueo automático?", a: "Tras 15 minutos de inactividad la app se bloquea y pide tu contraseña para continuar. También puedes cerrar todo al instante con el 'Modo pánico' del menú de usuario." },
  { q: "¿Puedo exportar mis datos?", a: "Sí. Ajustes → Datos y privacidad permite crear una copia de seguridad o exportar todos tus metadatos y notas en JSON. Las contraseñas van cifradas dentro de esa copia." },
];

export default function HelpView() {
  const { setView } = useAegis();
  const [openGuide, setOpenGuide] = useState<string | null>(null);

  return (
    <div className="space-y-5">
      <SectionTitle title="Centro de ayuda" subtitle="Guías rápidas, seguridad y respuestas frecuentes" />

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {GUIDES.map((g) => (
          <button key={g.title} onClick={() => setOpenGuide(g.title === openGuide ? null : g.title)}
            className={`text-left rounded-2xl border bg-card p-5 transition-all hover:shadow-sm ${openGuide === g.title ? "ring-2" : ""}`}
            style={openGuide === g.title ? { borderColor: "var(--av-accent)" } : undefined}>
            <div className="w-10 h-10 rounded-xl flex items-center justify-center mb-3" style={{ background: "color-mix(in srgb, var(--av-primary) 10%, transparent)" }}>
              <g.icon className="w-5 h-5" style={{ color: "var(--av-primary)" }} />
            </div>
            <h3 className="font-semibold text-sm">{g.title}</h3>
            {openGuide === g.title && (
              <ol className="mt-3 space-y-2 av-fade-up">
                {g.steps.map((s, i) => (
                  <li key={i} className="flex gap-2 text-xs text-muted-foreground">
                    <span className="w-4.5 h-4.5 rounded-full text-[10px] font-bold text-white flex items-center justify-center shrink-0" style={{ background: "var(--av-accent)" }}>{i + 1}</span>
                    {s}
                  </li>
                ))}
              </ol>
            )}
          </button>
        ))}
      </div>

      <div className="rounded-2xl border bg-card p-5">
        <h2 className="font-semibold mb-3 flex items-center gap-2"><Lock className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Preguntas frecuentes</h2>
        <Accordion type="single" collapsible className="w-full">
          {FAQ.map((f) => (
            <AccordionItem key={f.q} value={f.q}>
              <AccordionTrigger className="text-sm text-left">{f.q}</AccordionTrigger>
              <AccordionContent className="text-sm text-muted-foreground">{f.a}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </div>

      <div className="rounded-2xl border bg-card p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold text-sm">¿Todo listo para organizar tu espacio?</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Crea una bóveda y sube tu primer archivo en menos de un minuto.</p>
        </div>
        <button className="text-sm font-medium rounded-lg px-4 py-2 text-white" style={{ background: "var(--av-accent)" }} onClick={() => setView("vaults")}>
          Ir a Mis bóvedas
        </button>
      </div>
    </div>
  );
}

'use client';

// ============================================================
// Visor 360° principal del tour.
// Carga Pannellum dinámicamente (sin SSR) y monta una escena
// configurada con sus hotspots. Permite cambiar entre escenas
// vía miniaturas o hotspots.
// ============================================================

import dynamic from 'next/dynamic';
import { useState, useCallback, useEffect, useRef } from 'react';
import { Logo } from '@/components/ui/Logo';
import { showToast } from '@/components/ui/Toast';
import { getTrackById, getTrackUrl } from '@/lib/musicLibrary';
import type { PannellumHandle } from './PannellumViewer';
import { GalleryLightbox, type GalleryPhoto } from './GalleryLightbox';

const Pannellum = dynamic(() => import('./PannellumViewer').then((m) => m.PannellumViewer), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-black text-xs text-text-subtle">
      Cargando visor 360°…
    </div>
  ),
});

// Visor de escenas de VIDEO 360 (Pannellum solo hace fotos). Se carga aparte y
// solo cuando el tour tiene alguna escena de video → los tours de puras fotos
// no pagan ni un KB extra.
const Video360 = dynamic(() => import('./Video360Viewer').then((m) => m.Video360Viewer), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-black text-xs text-text-subtle">
      Cargando video 360°…
    </div>
  ),
});

export type ViewerScene = {
  id: string;
  title: string;
  url: string;
  // Tipo de escena: 'photo' = panorama 360 (Pannellum) · 'video' = video 360
  // (Video360Viewer). Si no viene, se asume foto — así los tours de siempre
  // siguen funcionando igual.
  kind?: 'photo' | 'video';
  // Playlist HLS de Bunny — solo en escenas de video.
  videoUrl?: string | null;
  description?: string | null;
  // URL firmada de audio narración (no pasa por proxy: no requiere CORS).
  audioUrl?: string | null;
  // Posición en el plano 2D (0..1) — null si no se ha colocado el pin.
  floorplanX?: number | null;
  floorplanY?: number | null;
};
export type ViewerHotspot = {
  id: string;
  scene_id: string;
  target_scene_id: string | null;
  pitch: number;
  yaw: number;
  label: string | null;
  kind: 'navigation' | 'info' | 'url';
  info_text: string | null;
  info_image_url: string | null;
  external_url: string | null;
  // Título de la escena destino — calculado en TourViewer y pasado
  // al PannellumViewer para mostrar en el tooltip del hotspot.
  target_title?: string | null;
  // URL del panorama de la escena destino (para preview tipo portal en hover).
  target_image_url?: string | null;
};

// Títulos sin emojis (en mayúsculas espaciadas se veían "de plantilla").
function limpiarTitulo(t: string | null | undefined): string {
  return String(t ?? '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// "200000000" → "$ 200.000.000". Si ya viene con texto ("Desde $200 M"), se respeta.
function formatearPrecio(p: string | null | undefined): string {
  const s = String(p ?? '').trim();
  if (!s) return '';
  const solo = s.replace(/[$\s.,]/g, '');
  if (/^\d{4,}$/.test(solo)) return '$ ' + Number(solo).toLocaleString('es-CO');
  return s;
}

export function TourViewer({
  slug,
  projectName,
  scenes,
  hotspots,
  isPreview = false,
  isInactive = false,
  logoUrl,
  whatsappPhone,
  whatsappMessage,
  brandColor,
  isEmbed = false,
  floorplanUrl,
  specs,
  backgroundMusicId,
  backgroundMusicVolume,
  welcomeVideoUrl,
  gallery = [],
  coverUrl,
  clientName,
}: {
  slug: string;
  projectName: string;
  scenes: ViewerScene[];
  hotspots: ViewerHotspot[];
  // Modo preview de admin (bypass contraseña).
  isPreview?: boolean;
  // El proyecto está desactivado (solo visible en preview).
  isInactive?: boolean;
  // Si el proyecto tiene logo propio, lo usamos en vez del global.
  logoUrl?: string | null;
  // Botón flotante de WhatsApp (opcional).
  whatsappPhone?: string | null;
  whatsappMessage?: string | null;
  // Color de marca del proyecto (default dorado FOCO).
  brandColor?: string | null;
  // Modo embed (dentro de iframe en sitio externo).
  isEmbed?: boolean;
  // URL firmada del plano 2D si el proyecto tiene uno.
  floorplanUrl?: string | null;
  // Ficha del inmueble (opcional, todos campos opcionales).
  specs?: {
    imageUrl: string | null;
    title: string | null;
    price: string | null;
    features: string | null;
    description: string | null;
  };
  // Música de fondo del tour (opcional). Si backgroundMusicId es null,
  // no se renderiza el componente.
  backgroundMusicId?: string | null;
  backgroundMusicVolume?: number | null;
  // Video de bienvenida del agente (opcional). URL firmada del MP4.
  welcomeVideoUrl?: string | null;
  // Galería de fotos planas (no 360°). Si está vacía, el botón no aparece.
  gallery?: GalleryPhoto[];
  // URL firmada de la portada — usada como fondo blur del intro.
  coverUrl?: string | null;
  // Nombre del cliente/inmobiliaria — subtítulo del intro.
  clientName?: string | null;
}) {
  // Color final usado en hotspots, acentos.
  const color = brandColor || '#d4af37';
  const [activeId, setActiveId] = useState<string>(scenes[0]?.id);
  const [fullscreen, setFullscreen] = useState(false);
  // Hotspot tipo 'info' actualmente abierto en modal (null = cerrado).
  const [infoModal, setInfoModal] = useState<ViewerHotspot | null>(null);
  // Modal ficha del inmueble.
  const [specsModalOpen, setSpecsModalOpen] = useState(false);
  // Lightbox de galería de fotos planas.
  const [galleryOpen, setGalleryOpen] = useState(false);
  const hasGallery = gallery.length > 0;

  // ¿Hay ficha del inmueble para mostrar?
  const hasSpecs = !!(
    specs?.imageUrl ||
    specs?.title ||
    specs?.price ||
    specs?.features ||
    specs?.description
  );
  const featuresList = (specs?.features ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  // Intro cinematográfico: espera click del usuario para entrar al tour.
  // El click también desbloquea el autoplay de audio/video (Chrome policy).
  // isEmbed skipea el intro directo (embebido en otro sitio, ya hay contexto).
  const [introVisible, setIntroVisible] = useState(!isEmbed);
  // Fase de salida del intro: fade suave antes de desmontar del DOM.
  const [introExiting, setIntroExiting] = useState(false);
  function dismissIntro() {
    setIntroExiting(true);
    setTimeout(() => setIntroVisible(false), 800);
  }
  const titulo = limpiarTitulo(projectName) || projectName;
  const precio = formatearPrecio(specs?.price);
  // Orden de la bienvenida (antes cada cosa salía con su propio reloj y se
  // amontonaban): 1) portada → 2) video del agente (si hay) → 3) guía breve.
  const [welcomeListo, setWelcomeListo] = useState(!welcomeVideoUrl || isPreview);
  const guiaActiva = !introVisible && welcomeListo && !isPreview;
  // iPhone no tiene pantalla completa para páginas: no se muestra un botón que no hace nada.
  const [puedeFullscreen, setPuedeFullscreen] = useState(true);
  useEffect(() => {
    setPuedeFullscreen(!!(document.fullscreenEnabled && document.documentElement.requestFullscreen));
  }, []);
  // ¿Hay sonido en este tour? (para la sugerencia de la portada)
  const tieneSonido = !!backgroundMusicId || scenes.some((s) => !!s.audioUrl);

  // Backgrounds del intro — rotan como trailer cinematográfico.
  // Prioriza galería (fotos planas livianas y no distorsionadas). Si no
  // hay galería, usa cover + primeras 3 escenas 360° (con blur intenso
  // la distorsión equirectangular no se nota). Máximo 8 para performance.
  // Sin repetidos: si la portada es la misma foto de una escena, se usa una vez.
  const introBackgrounds = Array.from(new Set([
    ...(coverUrl ? [coverUrl] : []),
    ...gallery.slice(0, 8).map((g) => g.url),
    ...(gallery.length === 0 ? scenes.slice(0, 3).map((s) => s.url) : []),
  ].filter(Boolean))).slice(0, 8);
  const [bgIndex, setBgIndex] = useState(0);
  useEffect(() => {
    if (!introVisible || introBackgrounds.length <= 1) return;
    const interval = setInterval(() => {
      setBgIndex((i) => (i + 1) % introBackgrounds.length);
    }, 4500);
    return () => clearInterval(interval);
  }, [introVisible, introBackgrounds.length]);

  // Música de fondo + ducking: cuando la narración de la escena
  // está sonando, BackgroundMusic baja su volumen automáticamente.
  const musicTrack = getTrackById(backgroundMusicId);
  const [narrationPlaying, setNarrationPlaying] = useState(false);

  // Recorrido automático: cuando está activo, avanza por las escenas
  // en orden. Si la escena tiene narración, espera a que termine; si
  // no, espera 8s antes de saltar a la siguiente.
  const [isAutoTour, setIsAutoTour] = useState(false);
  const autoTourTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const advanceTour = useCallback(() => {
    const idx = scenes.findIndex((s) => s.id === activeId);
    const next = scenes[idx + 1];
    if (next) {
      setActiveId(next.id);
    } else {
      // Terminamos. Vuelve a la primera y apaga el modo auto.
      setIsAutoTour(false);
      if (scenes[0]) setActiveId(scenes[0].id);
    }
  }, [scenes, activeId]);

  // Timer de 8s cuando la escena actual NO tiene narración.
  useEffect(() => {
    if (autoTourTimerRef.current) {
      clearTimeout(autoTourTimerRef.current);
      autoTourTimerRef.current = null;
    }
    if (!isAutoTour) return;
    const current = scenes.find((s) => s.id === activeId);
    if (!current) return;
    // Si tiene audio, el componente de audio se encarga (vía onEnded).
    if (current.audioUrl) return;
    // Sin audio: timer fijo.
    autoTourTimerRef.current = setTimeout(advanceTour, 8000);
    return () => {
      if (autoTourTimerRef.current) {
        clearTimeout(autoTourTimerRef.current);
        autoTourTimerRef.current = null;
      }
    };
  }, [isAutoTour, activeId, scenes, advanceTour]);

  // Handle del visor Pannellum (para Home, VR, etc).
  const pnRef = useRef<PannellumHandle | null>(null);
  const [vrActive, setVrActive] = useState(false);
  // Yaw actual del visor — polled para mostrar radar en el minimap.
  const [currentYaw, setCurrentYaw] = useState<number>(0);
  useEffect(() => {
    const id = setInterval(() => {
      const y = pnRef.current?.getYaw?.();
      if (typeof y === 'number') setCurrentYaw(y);
    }, 120);
    return () => clearInterval(id);
  }, []);

  const activeScene = scenes.find((s) => s.id === activeId);
  // Enriquecemos cada hotspot con el título de su escena destino para que
  // el tooltip muestre "Sala de espera" en vez de la etiqueta genérica.
  const activeHotspots = hotspots
    .filter((h) => h.scene_id === activeId)
    .map((h) => {
      if (h.kind !== 'navigation' || !h.target_scene_id) {
        return { ...h, target_title: null, target_image_url: null };
      }
      const target = scenes.find((s) => s.id === h.target_scene_id);
      return {
        ...h,
        target_title: target?.title ?? null,
        target_image_url: target?.url ?? null,
      };
    });

  const goToScene = useCallback((sceneId: string) => {
    setActiveId(sceneId);
  }, []);

  // PRECARGA: apenas se entra a un espacio, se descargan en segundo plano los
  // espacios a los que llevan sus aros (y el siguiente en orden). Así la
  // transición es inmediata, sin esperar la descarga de la panorámica.
  const precargadas = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (introVisible) return;
    const idx = scenes.findIndex((s) => s.id === activeId);
    const destinos = new Set<string>();
    hotspots.forEach((h) => {
      if (h.scene_id === activeId && h.kind === 'navigation' && h.target_scene_id) destinos.add(h.target_scene_id);
    });
    if (scenes[idx + 1]) destinos.add(scenes[idx + 1].id);
    const t = setTimeout(() => {
      destinos.forEach((id) => {
        const s = scenes.find((x) => x.id === id);
        if (!s || s.kind === 'video' || !s.url || precargadas.current.has(s.url)) return;
        precargadas.current.add(s.url);
        const img = new Image();
        img.decoding = 'async';
        img.src = s.url;
      });
    }, 1200); // después de que el espacio actual terminó de cargar
    return () => clearTimeout(t);
  }, [activeId, introVisible, scenes, hotspots]);

  // Detectar cambios de fullscreen para sincronizar el icono.
  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // Tracking de vistas por escena para stats. Cuando cambia la escena
  // activa (o al desmontar), envía la duración de la escena anterior.
  // No tracking en modo preview (admin).
  const sceneEnterTimeRef = useRef<{ id: string; t: number } | null>(null);
  useEffect(() => {
    if (isPreview || !activeId) return;
    // Si había una escena previa, mandar su duración.
    const prev = sceneEnterTimeRef.current;
    if (prev && prev.id !== activeId) {
      const duration = Date.now() - prev.t;
      // Fire-and-forget; no bloqueamos UI.
      fetch(`/api/tour/${slug}/scene-view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scene_id: prev.id, duration_ms: duration }),
        keepalive: true,
      }).catch(() => {});
    }
    sceneEnterTimeRef.current = { id: activeId, t: Date.now() };

    // Al desmontar (cerrar pestaña, salir del tour) registra la actual.
    return () => {
      const cur = sceneEnterTimeRef.current;
      if (!cur || isPreview) return;
      const duration = Date.now() - cur.t;
      fetch(`/api/tour/${slug}/scene-view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scene_id: cur.id, duration_ms: duration }),
        keepalive: true,
      }).catch(() => {});
    };
  }, [activeId, isPreview, slug]);

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  }

  return (
    <div className="fixed inset-0 flex flex-col bg-black text-white">
      {/* Intro cinematográfico: espera click para entrar al tour.
          El click también desbloquea el autoplay de audio/video en Chrome. */}
      {introVisible && (
        <div
          onClick={dismissIntro}
          className={`fixed inset-0 z-50 flex cursor-pointer flex-col items-center justify-center bg-black transition-opacity duration-700 ${
            introExiting ? 'opacity-0' : 'opacity-100 animate-fade-in'
          }`}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              dismissIntro();
            }
          }}
          aria-label="Tocar para entrar al tour"
        >
          {/* Fondo rotante — trailer cinematográfico entre las fotos
              disponibles. Cada imagen se cross-fade contra la siguiente
              cada 4.5s. Con solo 1 imagen queda estática. */}
          {introBackgrounds.length > 0 && (
            <>
              {introBackgrounds.map((url, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={url}
                  src={url}
                  alt=""
                  aria-hidden="true"
                  className={`intro-kenburns pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-[1800ms] ease-in-out ${
                    i === bgIndex ? 'opacity-60' : 'opacity-0'
                  } ${i % 2 ? 'kb-b' : 'kb-a'}`}
                  style={{ filter: 'blur(2px) saturate(1.05)' }}
                  draggable={false}
                />
              ))}
              {/* Movimiento de cámara lento (Ken Burns) sobre las fotos del
                  propio proyecto: cada tour nuevo tiene entrada "de cine" sin
                  producir nada extra. (Estilos en el bloque de la portada.) */}
              <div
                className="pointer-events-none absolute inset-0"
                style={{
                  background: `radial-gradient(ellipse at center, rgba(0,0,0,0.38) 0%, rgba(0,0,0,0.62) 60%, rgba(0,0,0,0.94) 100%)`,
                }}
              />
            </>
          )}

          {/* Contenido centrado: sobrio y editorial (marca arriba, título,
              datos del recorrido, un solo botón claro). */}
          <div className="intro-cascada relative z-10 flex w-full max-w-3xl flex-col items-center px-6 text-center">
            {logoUrl ? (
              <span className="mb-9 inline-flex items-center rounded-lg bg-white/95 px-4 py-2 shadow-2xl">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={logoUrl}
                  alt={titulo}
                  className="h-10 w-auto sm:h-12"
                  draggable={false}
                />
              </span>
            ) : (
              <p
                className="mb-8 text-[10px] font-semibold uppercase tracking-[0.45em]"
                style={{ color }}
              >
                FOCO · Recorrido virtual
              </p>
            )}

            <h1
              className="font-display font-medium leading-[1.12] tracking-[0.04em] text-white"
              style={{
                fontSize: 'clamp(30px, 6.2vw, 64px)',
                textShadow: '0 4px 30px rgba(0,0,0,0.55)',
                textWrap: 'balance',
              } as React.CSSProperties}
            >
              {titulo}
            </h1>

            <div className="mt-6 flex items-center gap-3 text-[10px] uppercase tracking-[0.32em] text-white/65 sm:text-[11px]">
              <span className="h-px w-8 sm:w-12" style={{ background: color }} />
              <span>
                Tour 360° · {scenes.length} {scenes.length === 1 ? 'espacio' : 'espacios'}
              </span>
              <span className="h-px w-8 sm:w-12" style={{ background: color }} />
            </div>

            {clientName && (
              <p className="mt-4 text-xs uppercase tracking-[0.28em] text-white/45">
                {clientName}
              </p>
            )}

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                dismissIntro();
              }}
              className="group mt-12 inline-flex min-h-[50px] items-center gap-3 rounded-full px-8 text-[12px] font-semibold uppercase tracking-[0.24em] text-black transition-transform duration-200 hover:scale-[1.03] active:scale-[0.98] sm:mt-14 sm:text-[13px]"
              style={{ background: color, boxShadow: `0 14px 40px -14px ${color}` }}
            >
              <span>Entrar al recorrido</span>
              <svg viewBox="0 0 24 24" className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </button>

            {tieneSonido && (
              <p className="mt-5 flex items-center gap-2 text-[11px] text-white/45">
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M11 5 6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
                </svg>
                Activa el sonido para la experiencia completa
              </p>
            )}
          </div>

          {/* Firma discreta de la productora */}
          <p className="absolute inset-x-0 bottom-6 z-10 px-6 text-center text-[9px] uppercase tracking-[0.22em] text-white/30 sm:text-[10px] sm:tracking-[0.3em]" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
            Producido por FOCO Vídeo y Fotografía
          </p>

          <style jsx>{`
            .intro-cascada > :global(*) {
              opacity: 0;
              transform: translateY(10px);
              animation: introEntra 0.8s cubic-bezier(0.2, 0.7, 0.2, 1) forwards;
            }
            .intro-cascada > :global(*:nth-child(2)) { animation-delay: 0.12s; }
            .intro-cascada > :global(*:nth-child(3)) { animation-delay: 0.24s; }
            .intro-cascada > :global(*:nth-child(4)) { animation-delay: 0.36s; }
            .intro-cascada > :global(*:nth-child(5)) { animation-delay: 0.48s; }
            .intro-cascada > :global(*:nth-child(6)) { animation-delay: 0.6s; }
            @keyframes introEntra { to { opacity: 1; transform: none; } }
            :global(.intro-kenburns) { transform-origin: 50% 50%; }
            :global(.kb-a) { animation: kbA 14s ease-in-out infinite alternate; }
            :global(.kb-b) { animation: kbB 14s ease-in-out infinite alternate; }
            @keyframes kbA { from { transform: scale(1.06) translate(0, 0); } to { transform: scale(1.2) translate(-2.5%, -1.5%); } }
            @keyframes kbB { from { transform: scale(1.2) translate(2%, 1%); } to { transform: scale(1.06) translate(-1%, 0); } }
            @media (prefers-reduced-motion: reduce) {
              .intro-cascada > :global(*) { animation: none; opacity: 1; transform: none; }
              :global(.kb-a), :global(.kb-b) { animation: none; transform: scale(1.08); }
            }
          `}</style>
        </div>
      )}

      {/* Banner de vista previa de admin */}
      {isPreview && (
        <div className="z-30 flex items-center justify-center gap-3 border-b border-gold/30 bg-gold/10 px-4 py-1.5 text-[11px] font-medium uppercase tracking-wider text-gold backdrop-blur">
          <span>Vista previa (admin)</span>
          {isInactive && (
            <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-red-200">
              Tour desactivado · no visible para clientes
            </span>
          )}
        </div>
      )}

      {/* Visor 360° (ocupa toda la altura).
          Según el tipo de escena se usa un motor u otro:
          foto → Pannellum (con hotspots) · video → Video360Viewer (esfera). */}
      <div className="relative flex-1">
        {activeScene && activeScene.kind === 'video' && activeScene.videoUrl ? (
          <Video360
            key={activeScene.id}
            videoUrl={activeScene.videoUrl}
            poster={activeScene.url || null}
          />
        ) : activeScene ? (
          <Pannellum
            key={activeScene.id}
            imageUrl={activeScene.url}
            hotspots={activeHotspots}
            brandColor={color}
            onReady={(h) => {
              pnRef.current = h;
            }}
            onHotspotClick={(h) => {
              if (h.kind === 'info') {
                setInfoModal(h);
              } else if (h.kind === 'url' && h.external_url) {
                window.open(h.external_url, '_blank', 'noopener,noreferrer');
              } else if (h.target_scene_id) {
                goToScene(h.target_scene_id);
              }
            }}
          />
        ) : null}

        {/* Guía breve e inteligente (reemplaza la mano gigante + el tutorial
            de 3 ventanas que interrumpía a los 9 s): dos indicaciones
            discretas, en contexto, que se van solas en cuanto la persona
            hace lo que se le explica. Una sola vez por dispositivo. */}
        <GuiaTour
          activa={guiaActiva}
          color={color}
          activeId={activeId}
          variasEscenas={scenes.length > 1}
          hayPuntos={activeHotspots.some((h) => h.kind === 'navigation' && !!h.target_scene_id)}
        />

        {/* "Capítulo": al llegar a cada espacio aparece su nombre en grande,
            elegante, y se desvanece solo (no tapa ni pide nada). */}
        {!introVisible && activeScene && (
          <TituloEspacio
            // OJO: key distinta a la del visor (son hermanos): con la misma key
            // React no desmontaba el espacio anterior (quedaban 2 visores).
            key={'titulo-' + activeScene.id}
            titulo={limpiarTitulo(activeScene.title)}
            numero={scenes.findIndex((s) => s.id === activeScene.id) + 1}
            total={scenes.length}
            color={color}
          />
        )}

        {/* Video de bienvenida del agente: justo al entrar (antes salía a
            los 9 s, cuando la persona ya estaba explorando). Una sola vez. */}
        {!isPreview && welcomeVideoUrl && (
          <WelcomeVideoModal
            src={welcomeVideoUrl}
            slug={slug}
            color={color}
            activo={!introVisible}
            onListo={() => setWelcomeListo(true)}
          />
        )}

        {/* Overlay logo: ubicado bajo la barra lateral derecha, más chico.
            Si el proyecto tiene logo propio lo usa, sino el global. */}
        <div className="pointer-events-none absolute right-4 bottom-4 z-20">
          {logoUrl ? (
            <span className="inline-flex items-center rounded-md bg-white/95 px-1.5 py-0.5 shadow-sm">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={logoUrl}
                alt={projectName}
                className="h-5 w-auto"
                draggable={false}
              />
            </span>
          ) : (
            <Logo
              asLink={false}
              className="rounded-md bg-black/50 px-2 py-1 backdrop-blur text-[10px]"
            />
          )}
        </div>

        {/* Velo superior suave: el título se lee sobre cualquier cielo */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-28 bg-gradient-to-b from-black/55 to-transparent sm:h-32" />

        {/* Título del recorrido + espacio actual.
            Celular: compacto arriba a la izquierda (1 línea, no tapa la vista).
            PC: centrado, en serif elegante. */}
        {activeScene && (
          <div className="pointer-events-none absolute left-4 right-[64px] top-3.5 z-20 flex flex-col sm:left-1/2 sm:right-auto sm:top-6 sm:max-w-[70%] sm:-translate-x-1/2 sm:items-center sm:text-center">
            <h2
              className="font-display truncate text-[15px] font-medium tracking-[0.06em] text-white sm:text-2xl sm:tracking-[0.12em]"
              style={{ textShadow: '0 2px 12px rgba(0,0,0,0.7)', maxWidth: '100%' }}
            >
              {titulo}
            </h2>
            <div className="mt-1 flex max-w-full items-center gap-2.5 text-[10px] uppercase tracking-[0.22em] text-white/70 sm:gap-3">
              <span className="hidden h-px w-6 shrink-0 bg-white/40 sm:block" />
              <span className="truncate">
                <span style={{ color }}>●</span>&nbsp; {activeScene.title}
              </span>
              <span className="hidden h-px w-6 shrink-0 bg-white/40 sm:block" />
            </div>
            {activeScene.description && (
              <p
                className="mt-2 hidden max-w-md text-[12px] leading-snug text-white/80 sm:block"
                style={{ textShadow: '0 1px 6px rgba(0,0,0,0.6)' }}
              >
                {activeScene.description}
              </p>
            )}
          </div>
        )}

        {/* Barra lateral derecha de acciones */}
        <div className="absolute right-2.5 top-1/2 z-20 flex -translate-y-1/2 flex-col items-center gap-1 rounded-full border border-white/10 bg-[rgba(14,12,10,0.58)] px-1 py-1.5 backdrop-blur-xl sm:right-4 sm:gap-1.5 sm:px-1.5 sm:py-2" style={{ boxShadow: '0 14px 36px rgba(0,0,0,0.45), inset 0 0 0 1px rgba(212,175,55,0.14), inset 0 1px 0 rgba(255,255,255,0.06)' }}>
          {/* Home: reset vista a 0,0 */}
          <button
            type="button"
            onClick={() => pnRef.current?.reset()}
            className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full bg-transparent text-white/85 transition-colors hover:bg-white/10 hover:text-white"
            title="Volver a la vista inicial"
            aria-label="Home"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-5h-2v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            </svg>
          </button>

          {/* VR / giroscopio (móvil) */}
          <button
            type="button"
            onClick={() => {
              const active = pnRef.current?.toggleOrientation?.() ?? false;
              setVrActive(active);
              if (active && document.documentElement.requestFullscreen) {
                document.documentElement.requestFullscreen().catch(() => {});
              }
            }}
            className={`flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full transition-colors ${
              vrActive
                ? 'bg-gold text-black hover:bg-gold-light'
                : 'bg-transparent text-white/85 hover:bg-white/10 hover:text-white'
            }`}
            title="Modo VR / Giroscopio (mueve el celular para mirar)"
            aria-label="VR"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 7h18a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-5l-3-3h-2l-3 3H3a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z" />
              <circle cx="7.5" cy="12" r="1.5" />
              <circle cx="16.5" cy="12" r="1.5" />
            </svg>
          </button>

          {/* Share: Web Share API en móvil, fallback copy link */}
          <button
            type="button"
            onClick={async () => {
              const shareUrl = `${window.location.origin}/tour/${slug}`;
              if (navigator.share) {
                try {
                  await navigator.share({
                    title: projectName,
                    text: `Tour 360° de ${projectName}`,
                    url: shareUrl,
                  });
                } catch {}
              } else {
                try {
                  await navigator.clipboard.writeText(shareUrl);
                  showToast('success', 'Link copiado al portapapeles');
                } catch {
                  showToast('error', 'No se pudo copiar');
                }
              }
            }}
            className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full bg-transparent text-white/85 transition-colors hover:bg-white/10 hover:text-white"
            title="Compartir tour"
            aria-label="Share"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="18" cy="5" r="3" />
              <circle cx="6" cy="12" r="3" />
              <circle cx="18" cy="19" r="3" />
              <line x1="8.6" y1="13.5" x2="15.4" y2="17.5" />
              <line x1="15.4" y1="6.5" x2="8.6" y2="10.5" />
            </svg>
          </button>

          {/* Separador */}
          <div className="my-1 h-px w-5 bg-gradient-to-r from-transparent via-gold/60 to-transparent" />

          {/* Recorrido guiado: solo si hay 2+ escenas */}
          {scenes.length > 1 && (
            <button
              type="button"
              onClick={() => setIsAutoTour((v) => !v)}
              className={`flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full transition-colors ${
                isAutoTour
                  ? 'bg-gold text-black hover:bg-gold-light animate-pulse-gold'
                  : 'bg-transparent text-white/85 hover:bg-white/10 hover:text-white'
              }`}
              title={
                isAutoTour
                  ? 'Detener recorrido guiado'
                  : 'Comenzar recorrido guiado (avanza solo por las escenas)'
              }
              aria-label="Recorrido guiado"
            >
              {isAutoTour ? (
                // Ícono stop
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
                  <rect x="6" y="6" width="12" height="12" rx="1.5" />
                </svg>
              ) : (
                // Ícono "play en círculo" (auto-tour)
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <polygon points="10,8 16,12 10,16" fill="currentColor" stroke="none" />
                </svg>
              )}
            </button>
          )}

          {/* Skip a la siguiente escena (solo si auto-tour activo) */}
          {isAutoTour && (
            <button
              type="button"
              onClick={advanceTour}
              className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full bg-transparent text-white/85 transition-colors hover:bg-white/10 hover:text-white"
              title="Saltar a la siguiente escena"
              aria-label="Siguiente escena"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
                <polygon points="5,4 15,12 5,20" />
                <rect x="17" y="4" width="2.5" height="16" rx="0.5" />
              </svg>
            </button>
          )}

          {/* Audio de la escena (si la escena tiene audio cargado) */}
          {activeScene?.audioUrl && (
            <SceneAudioButton
              key={activeScene.id}
              src={activeScene.audioUrl}
              onPlayingChange={setNarrationPlaying}
              autoStart={isAutoTour}
              onEnded={isAutoTour ? advanceTour : undefined}
            />
          )}

          {/* Música de fondo del tour (autoplay muteado por default) */}
          {musicTrack && (
            <BackgroundMusic
              src={getTrackUrl(musicTrack)}
              baseVolume={backgroundMusicVolume ?? 0.4}
              ducking={narrationPlaying}
              startAfterMs={2500}
            />
          )}

          {/* Galería de fotos planas (si el proyecto tiene fotos cargadas) */}
          {hasGallery && (
            <button
              type="button"
              onClick={() => setGalleryOpen(true)}
              className="relative flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full bg-transparent text-white/85 transition-colors hover:bg-white/10 hover:text-white"
              title={`Ver galería (${gallery.length} foto${gallery.length === 1 ? '' : 's'})`}
              aria-label="Galería de fotos"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" />
                <path d="M21 15l-5-5L5 21" />
              </svg>
              {/* Badge con el conteo de fotos */}
              <span
                className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-semibold text-black"
                style={{ backgroundColor: color }}
              >
                {gallery.length}
              </span>
            </button>
          )}

          {/* WhatsApp (si el proyecto tiene número configurado) */}
          {whatsappPhone && (
            <a
              href={`https://wa.me/${whatsappPhone}${
                whatsappMessage
                  ? `?text=${encodeURIComponent(whatsappMessage)}`
                  : ''
              }`}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full bg-[#25D366] text-white transition-transform hover:scale-110"
              title="Contactar por WhatsApp"
              aria-label="WhatsApp"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
                <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
              </svg>
            </a>
          )}

          {/* Pantalla completa (solo donde el navegador la permite) */}
          {puedeFullscreen && (
          <button
            type="button"
            onClick={toggleFullscreen}
            className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full bg-transparent text-white/85 transition-colors hover:bg-white/10 hover:text-white"
            title={fullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
            aria-label="Pantalla completa"
          >
            {fullscreen ? (
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M9 9H4M9 9V4M9 9L4 4M15 9h5M15 9V4m0 5l5-5M9 15H4m5 0v5m0-5l-5 5M15 15h5m-5 0v5m0-5l5 5" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
              </svg>
            )}
          </button>
          )}
        </div>

        {/* Ficha del inmueble: dentro del relative flex-1 para que
            bottom-4 sea relativo al area del visor — sin overlap con
            el strip de thumbnails que vive afuera del flex-1. */}
        {hasSpecs && (
          <button
            type="button"
            onClick={() => setSpecsModalOpen(true)}
            className={`group absolute left-3 z-20 max-w-[62%] cursor-pointer rounded-xl border border-white/12 bg-black/65 px-3.5 py-2.5 text-left backdrop-blur-md transition-colors hover:bg-black/80 sm:left-4 sm:max-w-[280px] ${
              floorplanUrl ? 'bottom-[210px]' : 'bottom-3 sm:bottom-4'
            }`}
            title="Ver ficha del inmueble completa"
            style={{ borderLeft: `3px solid ${color}` }}
          >
            {specs?.title && (
              <div className="truncate text-[12px] font-semibold text-white">
                {limpiarTitulo(specs.title)}
              </div>
            )}
            {precio && (
              <div
                className="mt-0.5 text-[15px] font-semibold tabular-nums tracking-wide"
                style={{ color }}
              >
                {precio}
              </div>
            )}
            <div className="mt-1 flex items-center gap-1.5 text-[10px] uppercase tracking-[0.18em] text-white/60">
              <span>Ver ficha completa</span>
              <svg viewBox="0 0 24 24" className="h-3 w-3 transition-transform group-hover:translate-x-0.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </div>
          </button>
        )}
      </div>

      {/* Modal expandido de ficha del inmueble */}
      {specsModalOpen && hasSpecs && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setSpecsModalOpen(false)}
        >
          <div
            className="relative max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-border bg-bg-card shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setSpecsModalOpen(false)}
              className="absolute right-3 top-3 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/80"
              aria-label="Cerrar"
            >
              ✕
            </button>
            {specs?.imageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={specs.imageUrl}
                alt={specs.title ?? 'Ficha'}
                className="h-64 w-full object-cover"
              />
            )}
            <div className="space-y-4 p-6">
              {specs?.title && (
                <h2 className="font-display text-2xl font-medium tracking-wide text-text">
                  {specs.title}
                </h2>
              )}
              {precio && (
                <div
                  className="text-xl font-semibold tabular-nums tracking-wide"
                  style={{ color }}
                >
                  {precio}
                </div>
              )}
              {featuresList.length > 0 && (
                <ul className="space-y-1.5">
                  {featuresList.map((f, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 text-sm text-text-muted"
                    >
                      <span
                        className="mt-1 inline-block h-1.5 w-1.5 flex-shrink-0 rounded-full"
                        style={{ background: color }}
                      />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              )}
              {specs?.description && (
                <p className="whitespace-pre-line text-sm leading-relaxed text-text-muted">
                  {specs.description}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mini-mapa del plano 2D (esquina inferior izquierda) */}
      {floorplanUrl && (
        <FloorplanMinimap
          src={floorplanUrl}
          scenes={scenes}
          activeId={activeId}
          color={color}
          currentYaw={currentYaw}
          onPick={goToScene}
        />
      )}

      {/* Lightbox de la galería de fotos planas */}
      {galleryOpen && hasGallery && (
        <GalleryLightbox
          photos={gallery}
          color={color}
          onClose={() => setGalleryOpen(false)}
        />
      )}

      {/* Modal de hotspot informativo */}
      {infoModal && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
          onClick={() => setInfoModal(null)}
        >
          <div
            className="relative w-full max-w-md rounded-lg border border-border bg-bg-card p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setInfoModal(null)}
              className="absolute right-3 top-3 text-text-muted hover:text-text"
              aria-label="Cerrar"
            >
              ✕
            </button>
            {infoModal.label && (
              <h3 className="mb-3 text-base font-semibold tracking-wide text-text">
                {infoModal.label}
              </h3>
            )}
            {infoModal.info_image_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={infoModal.info_image_url}
                alt={infoModal.label ?? ''}
                className="mb-3 w-full rounded-md"
              />
            )}
            {infoModal.info_text && (
              <p className="whitespace-pre-line text-sm leading-relaxed text-text-muted">
                {infoModal.info_text}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Galería inferior de miniaturas (oculta en modo embed) */}
      {/* También dentro de la galería (embed): antes se ocultaba y, si el toque
          sobre los círculos fallaba, el cliente quedaba atrapado en la 1.ª escena. */}
      {scenes.length > 1 && (
        <div className="z-10 border-t border-white/[0.06] bg-gradient-to-t from-black via-black/90 to-black/70 backdrop-blur-md">
          <div
            className="flex gap-2 overflow-x-auto px-3 py-2.5 [scrollbar-width:none] sm:px-4 sm:py-3 [&::-webkit-scrollbar]:hidden"
            style={{ paddingBottom: 'max(10px, env(safe-area-inset-bottom))' }}
          >
            {scenes.map((s, i) => (
              <button
                key={s.id}
                type="button"
                onClick={() => goToScene(s.id)}
                className={`group relative h-14 w-24 flex-shrink-0 overflow-hidden rounded-lg border transition-all duration-300 sm:h-16 sm:w-28 ${
                  s.id === activeId
                    ? 'border-gold/90 opacity-100 shadow-[0_0_0_1px_rgba(212,175,55,0.45),0_8px_22px_rgba(0,0,0,0.55)]'
                    : 'border-white/10 opacity-70 hover:border-white/30 hover:opacity-100'
                }`}
                title={s.title}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={s.url}
                  alt={s.title}
                  loading="lazy"
                  decoding="async"
                  // @ts-expect-error fetchpriority aún no está en los tipos de React 18
                  fetchpriority="low"
                  className="h-full w-full object-cover"
                />
                <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/90 via-black/55 to-transparent px-2 pb-1 pt-5 text-left text-[10px] font-medium tracking-wide text-white">
                  <span className="mr-1 font-semibold" style={{ color: s.id === activeId ? color : 'rgba(255,255,255,0.55)' }}>{String(i + 1).padStart(2, '0')}</span>
                  {limpiarTitulo(s.title)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ===== Mini-mapa del plano 2D =====
// Pastilla flotante en la esquina inferior izquierda. Muestra el
// plano con un pin por escena. Click en pin → goToScene.
// Se puede colapsar/expandir.
function FloorplanMinimap({
  src,
  scenes,
  activeId,
  color,
  currentYaw,
  onPick,
}: {
  src: string;
  scenes: ViewerScene[];
  activeId: string;
  color: string;
  currentYaw: number;
  onPick: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(true);

  return (
    <div className="absolute left-4 bottom-4 z-20 max-w-[220px] overflow-hidden rounded-md border border-white/15 bg-black/55 backdrop-blur-md">
      <div className="flex items-center justify-between px-2.5 py-1.5">
        <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-text-muted">
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14" />
          </svg>
          Plano
        </span>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="text-text-muted hover:text-text"
          title={expanded ? 'Colapsar' : 'Expandir'}
        >
          {expanded ? '▾' : '▴'}
        </button>
      </div>
      {expanded && (
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt="Plano" className="block w-full" draggable={false} />
          {scenes.map((s, idx) => {
            if (s.floorplanX == null || s.floorplanY == null) return null;
            const isActive = s.id === activeId;
            return (
              <div
                key={s.id}
                className="absolute -translate-x-1/2 -translate-y-1/2"
                style={{
                  left: `${s.floorplanX * 100}%`,
                  top: `${s.floorplanY * 100}%`,
                }}
              >
                {/* Cono/radar de orientación (solo en pin activo) */}
                {isActive && (
                  <div
                    className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
                    style={{
                      width: 60,
                      height: 60,
                      transform: `translate(-50%, -50%) rotate(${currentYaw}deg)`,
                      transition: 'transform 80ms linear',
                    }}
                  >
                    <div
                      className="absolute left-1/2 top-1/2"
                      style={{
                        width: 0,
                        height: 0,
                        marginLeft: -18,
                        marginTop: -36,
                        borderLeft: '18px solid transparent',
                        borderRight: '18px solid transparent',
                        borderBottom: `30px solid ${color}`,
                        opacity: 0.4,
                        filter: `drop-shadow(0 0 4px ${color})`,
                      }}
                    />
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => onPick(s.id)}
                  className="relative flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-2 text-[9px] font-bold transition-transform hover:scale-110"
                  style={{
                    background: isActive ? color : 'rgba(0,0,0,0.7)',
                    color: isActive ? '#000' : '#fff',
                    borderColor: isActive ? '#fff' : 'rgba(255,255,255,0.8)',
                    boxShadow: isActive
                      ? `0 0 10px ${color}`
                      : '0 0 4px rgba(0,0,0,0.5)',
                  }}
                  title={s.title}
                >
                  {idx + 1}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ===== Botón de audio (encaja en la barra lateral) =====
function SceneAudioButton({
  src,
  onPlayingChange,
  autoStart = false,
  onEnded,
}: {
  src: string;
  // Avisa al padre cuando la narración arranca/para, para que la
  // música de fondo pueda hacer ducking.
  onPlayingChange?: (playing: boolean) => void;
  // En modo auto-tour, arranca solo al montar.
  autoStart?: boolean;
  // Callback cuando el audio termina naturalmente (usado por auto-tour).
  onEnded?: () => void;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);

  // Auto-start cuando se monta en modo auto-tour.
  useEffect(() => {
    if (!autoStart) return;
    const audio = ref.current;
    if (!audio) return;
    // Pequeño delay para que cargue metadata primero.
    const t = setTimeout(() => {
      audio.play().catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [autoStart]);

  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    const onPlay = () => {
      setPlaying(true);
      onPlayingChange?.(true);
    };
    const onPause = () => {
      setPlaying(false);
      onPlayingChange?.(false);
    };
    const onEndedHandler = () => {
      setPlaying(false);
      onPlayingChange?.(false);
      onEnded?.();
    };
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEndedHandler);
    return () => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEndedHandler);
      // Al cambiar de escena, asegurarse de soltar el ducking.
      onPlayingChange?.(false);
    };
  }, [onPlayingChange, onEnded]);

  function toggle() {
    const audio = ref.current;
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        className={`flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full transition-colors ${
          playing
            ? 'bg-gold text-black hover:bg-gold-light'
            : 'bg-transparent text-white/85 hover:bg-white/10 hover:text-white'
        }`}
        title={playing ? 'Pausar narración' : 'Escuchar narración'}
        aria-label="Audio"
      >
        {playing ? (
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <rect x="6" y="5" width="4" height="14" rx="1" />
            <rect x="14" y="5" width="4" height="14" rx="1" />
          </svg>
        ) : (
          // Icono altavoz con ondas (audio disponible)
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3a4.5 4.5 0 00-2.5-4.03v8.06A4.5 4.5 0 0016.5 12zM14 3.23v2.06A7 7 0 0119 12a7 7 0 01-5 6.71v2.06A9 9 0 0021 12 9 9 0 0014 3.23z" />
          </svg>
        )}
      </button>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio ref={ref} src={src} preload="metadata" />
    </>
  );
}

// ===== Música de fondo del tour (loop + ducking + mute) =====
// Componente que vive en la barra lateral derecha. Reproduce una
// pista en loop con autoplay muteado (cumple políticas browser),
// y muestra un botón mute/unmute que pulsa los primeros segundos
// para invitar al cliente a activar el sonido.
//
// Ducking: cuando `ducking === true` la música baja a baseVolume×0.15
// con fade de 200ms; vuelve a baseVolume al soltar.
function BackgroundMusic({
  src,
  baseVolume,
  ducking,
  startAfterMs = 0,
}: {
  src: string;
  baseVolume: number;
  ducking: boolean;
  // Espera N ms antes de intentar autoplay (deja terminar splash).
  startAfterMs?: number;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const fadeRafRef = useRef<number | null>(null);
  const [muted, setMuted] = useState(true);
  // Pulso visual del ícono hasta que el cliente interactúa por
  // primera vez con el botón. Indica "hay música, dale unmute".
  const [hasInteracted, setHasInteracted] = useState(false);

  // Arranca el audio muteado tras el delay (cumple autoplay policy).
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = baseVolume;
    audio.muted = true;
    const id = setTimeout(() => {
      audio.play().catch(() => {});
    }, startAfterMs);
    return () => clearTimeout(id);
  }, [baseVolume, startAfterMs]);

  // Fade del volumen para ducking. Cancela el RAF previo en cada cambio.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const target = ducking ? baseVolume * 0.15 : baseVolume;
    const start = audio.volume;
    const startTime = performance.now();
    const duration = 200;

    if (fadeRafRef.current) cancelAnimationFrame(fadeRafRef.current);

    function step(now: number) {
      if (!audio) return;
      const t = Math.min(1, (now - startTime) / duration);
      audio.volume = start + (target - start) * t;
      if (t < 1) {
        fadeRafRef.current = requestAnimationFrame(step);
      } else {
        fadeRafRef.current = null;
      }
    }
    fadeRafRef.current = requestAnimationFrame(step);

    return () => {
      if (fadeRafRef.current) cancelAnimationFrame(fadeRafRef.current);
    };
  }, [ducking, baseVolume]);

  function toggleMute() {
    const audio = audioRef.current;
    if (!audio) return;
    const next = !muted;
    audio.muted = next;
    setMuted(next);
    setHasInteracted(true);
    // Si el cliente unmutea y el audio aún no arrancó (autoplay bloqueado
    // pese a estar muted en algunos navegadores), lo dispara ahora.
    if (!next && audio.paused) {
      audio.play().catch(() => {});
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={toggleMute}
        className={`relative flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full transition-colors ${
          !muted
            ? 'bg-gold text-black hover:bg-gold-light'
            : 'bg-transparent text-white/85 hover:bg-white/10 hover:text-white'
        } ${!hasInteracted && muted ? 'animate-pulse-gold' : ''}`}
        title={muted ? 'Activar música del tour' : 'Silenciar música del tour'}
        aria-label={muted ? 'Activar música' : 'Silenciar música'}
      >
        {muted ? (
          // Altavoz tachado
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d="M16.5 12A4.5 4.5 0 0014 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.96 8.96 0 0021 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 003.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
          </svg>
        ) : (
          // Nota musical (música ON)
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6z" />
          </svg>
        )}
        {/* Punto rojo discreto mientras está muted y aún no han interactuado */}
        {!hasInteracted && muted && (
          <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-gold ring-2 ring-black/70" />
        )}
      </button>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio ref={audioRef} src={src} loop preload="auto" />
    </>
  );
}

// ===== Título de "capítulo" al llegar a un espacio =====
// Número del espacio + nombre en Cinzel entre filetes dorados. Entra, se queda
// un momento y se va solo (~2,8 s). No intercepta toques.
function TituloEspacio({
  titulo,
  numero,
  total,
  color,
}: {
  titulo: string;
  numero: number;
  total: number;
  color: string;
}) {
  if (!titulo) return null;
  const dos = (n: number) => String(n).padStart(2, '0');
  return (
    <div className="titulo-espacio pointer-events-none absolute inset-x-0 top-[33%] z-20 flex flex-col items-center px-14 text-center sm:px-8" aria-hidden="true">
      {/* Sombra suave detrás: se lee sobre cielo claro o paredes blancas */}
      <span
        className="te-fondo absolute left-1/2 top-1/2 -z-10 h-[190%] w-[min(560px,120%)] -translate-x-1/2 -translate-y-1/2"
        style={{ background: 'radial-gradient(closest-side, rgba(0,0,0,0.5), rgba(0,0,0,0.22) 55%, transparent)' }}
      />
      {total > 1 && (
        <span className="te-num text-[10px] font-semibold uppercase tracking-[0.42em]" style={{ color }}>
          {dos(numero)} <span className="text-white/45">/ {dos(total)}</span>
        </span>
      )}
      <span className="te-titulo mt-3 font-display font-medium leading-tight text-white" style={{ fontSize: 'clamp(22px, 5.4vw, 44px)', letterSpacing: '0.1em', textShadow: '0 2px 18px rgba(0,0,0,0.75)', textWrap: 'balance' } as React.CSSProperties}>
        {titulo}
      </span>
      <span className="te-filete mt-4 h-px w-24" style={{ background: `linear-gradient(90deg, transparent, ${color}, transparent)` }} />
      <style jsx>{`
        .titulo-espacio { animation: teSale 0.7s ease-in 2.4s forwards; }
        .te-fondo { opacity: 0; animation: teFondo 0.8s ease-out 0.25s forwards; }
        @keyframes teFondo { to { opacity: 1; } }
        .te-num { opacity: 0; animation: teEntra 0.7s cubic-bezier(0.2, 0.7, 0.2, 1) 0.35s forwards; }
        .te-titulo { opacity: 0; animation: teEntra 0.9s cubic-bezier(0.2, 0.7, 0.2, 1) 0.5s forwards; }
        .te-filete { transform: scaleX(0); animation: teFilete 1s cubic-bezier(0.2, 0.7, 0.2, 1) 0.7s forwards; }
        @keyframes teEntra { from { opacity: 0; transform: translateY(10px); letter-spacing: 0.22em; } to { opacity: 1; transform: none; } }
        @keyframes teFilete { to { transform: scaleX(1); } }
        @keyframes teSale { to { opacity: 0; transform: translateY(-6px); } }
        @media (prefers-reduced-motion: reduce) {
          .te-num, .te-titulo { animation: none; opacity: 1; }
          .te-filete { animation: none; transform: none; }
        }
      `}</style>
    </div>
  );
}

// ===== Guía breve del tour (inteligente) =====
// Reemplaza la mano gigante animada y el tutorial de 3 ventanas (que salía a
// los 9 s e interrumpía). Ahora son DOS indicaciones discretas, en contexto:
//   1) "Desliza / arrastra para mirar alrededor" → se va sola en cuanto la
//      persona arrastra la vista (o a los 8 s).
//   2) "Toca los círculos dorados…" (o "elige otro espacio abajo") → se va al
//      cambiar de espacio (o a los 8 s).
// Una sola vez por dispositivo, para TODOS los tours: quien ya conoce los
// recorridos de FOCO no la vuelve a ver (también respeta el tutorial viejo).
const GUIA_KEY = 'foco360-guia-v2';
const GUIA_VIEJA = 'foco360-tutorial-seen';

function GuiaTour({
  activa,
  color,
  activeId,
  variasEscenas,
  hayPuntos,
}: {
  activa: boolean;
  color: string;
  activeId: string;
  variasEscenas: boolean;
  hayPuntos: boolean;
}) {
  // 0 = nada · 1 = mirar alrededor · 2 = cambiar de espacio
  const [paso, setPaso] = useState<0 | 1 | 2>(0);
  const [saliendo, setSaliendo] = useState(false);
  const yaVista = useRef<boolean | null>(null);
  const escenaAlEmpezar = useRef<string>(activeId);
  const tactil = useRef(false);

  useEffect(() => {
    try {
      yaVista.current = !!(localStorage.getItem(GUIA_KEY) || localStorage.getItem(GUIA_VIEJA));
    } catch {
      yaVista.current = false;
    }
    tactil.current = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  }, []);

  // Arranca un instante después de entrar (deja ver el espacio primero).
  useEffect(() => {
    if (!activa || yaVista.current) return;
    const t = setTimeout(() => {
      try { localStorage.setItem(GUIA_KEY, new Date().toISOString()); } catch {}
      yaVista.current = true;
      escenaAlEmpezar.current = activeId;
      setPaso(1);
    }, 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activa]);

  // Cambio de paso con una salida suave.
  const irA = useCallback((siguiente: 0 | 1 | 2) => {
    setSaliendo(true);
    setTimeout(() => {
      setSaliendo(false);
      setPaso(siguiente);
    }, 350);
  }, []);

  // Paso 1: termina cuando la persona ARRASTRA la vista (lo aprendió) o a los 8 s.
  useEffect(() => {
    if (paso !== 1) return;
    let x0: number | null = null;
    let y0: number | null = null;
    let hecho = false;
    const terminar = () => {
      if (hecho) return;
      hecho = true;
      irA(variasEscenas ? 2 : 0);
    };
    const down = (e: PointerEvent) => { x0 = e.clientX; y0 = e.clientY; };
    const move = (e: PointerEvent) => {
      if (x0 == null || y0 == null) return;
      if (Math.hypot(e.clientX - x0, e.clientY - y0) > 18) terminar();
    };
    const up = () => { x0 = null; y0 = null; };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    const t = setTimeout(terminar, 8000);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
    };
  }, [paso, variasEscenas, irA]);

  // Paso 2: termina al cambiar de espacio o a los 8 s.
  useEffect(() => {
    if (paso !== 2) return;
    escenaAlEmpezar.current = activeId;
    const t = setTimeout(() => irA(0), 8000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paso, irA]);
  useEffect(() => {
    if (paso === 2 && activeId !== escenaAlEmpezar.current) irA(0);
  }, [activeId, paso, irA]);

  if (!paso) return null;

  const titulo =
    paso === 1
      ? tactil.current ? 'Desliza para mirar alrededor' : 'Arrastra para mirar alrededor'
      : hayPuntos
        ? 'Toca los círculos dorados para cambiar de espacio'
        : 'Elige otro espacio en la parte de abajo';
  const detalle =
    paso === 1
      ? tactil.current ? 'Pellizca para acercar' : 'Usa la rueda del mouse para acercar'
      : hayPuntos
        ? 'También puedes elegirlos abajo'
        : '';

  return (
    <div
      className={`guia-tour pointer-events-none absolute bottom-[150px] left-1/2 z-30 w-[min(92%,420px)] -translate-x-1/2 sm:bottom-8 ${
        saliendo ? 'guia-sale' : 'guia-entra'
      }`}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-3.5 rounded-2xl border border-white/12 bg-black/70 px-4 py-3 shadow-2xl backdrop-blur-md">
        <span
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
          style={{ border: `1px solid ${color}66`, color }}
          aria-hidden="true"
        >
          {paso === 1 ? (
            <svg viewBox="0 0 24 24" className="guia-mano h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11m0-1.5a1.5 1.5 0 0 1 3 0V11m0-.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.6a5 5 0 0 1-3.9-1.9L4.6 16a1.6 1.6 0 0 1 2.4-2.1L9 15.5" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3.2" />
              <circle cx="12" cy="12" r="8" className="guia-onda" />
            </svg>
          )}
        </span>
        <span className="min-w-0">
          <span className="block text-[13.5px] font-semibold leading-snug text-white">{titulo}</span>
          {detalle && <span className="mt-0.5 block text-[12px] leading-snug text-white/60">{detalle}</span>}
        </span>
      </div>
      <style jsx>{`
        .guia-entra { animation: guiaEntra 0.45s cubic-bezier(0.2, 0.7, 0.2, 1) both; }
        .guia-sale { animation: guiaSale 0.35s ease-in both; }
        @keyframes guiaEntra { from { opacity: 0; transform: translate(-50%, 10px); } to { opacity: 1; transform: translate(-50%, 0); } }
        @keyframes guiaSale { from { opacity: 1; transform: translate(-50%, 0); } to { opacity: 0; transform: translate(-50%, 6px); } }
        :global(.guia-mano) { animation: guiaMano 1.8s ease-in-out infinite; }
        @keyframes guiaMano { 0%, 100% { transform: translateX(-3px); } 50% { transform: translateX(3px); } }
        :global(.guia-onda) { transform-origin: 12px 12px; animation: guiaOnda 1.8s ease-out infinite; }
        @keyframes guiaOnda { from { opacity: 0.9; transform: scale(0.45); } to { opacity: 0; transform: scale(1.1); } }
        @media (prefers-reduced-motion: reduce) {
          .guia-entra, .guia-sale, :global(.guia-mano), :global(.guia-onda) { animation: none; }
        }
      `}</style>
    </div>
  );
}

// ===== Modal de video de bienvenida =====
// Aparece al cargar el tour si el proyecto tiene un video subido.
// Se muestra una sola vez por dispositivo y por slug (localStorage).
// El cliente puede saltarlo con "Comenzar tour" o esperar a que termine
// el video (botón cambia a "Cerrar"). Tiene su propio botón de mute.
function WelcomeVideoModal({
  src,
  slug,
  color,
  activo,
  onListo,
}: {
  src: string;
  slug: string;
  color: string;
  // true cuando la persona ya entró (pasó la portada).
  activo: boolean;
  // Se llama cuando el video se cierra (o si ya se había visto) → sigue la guía.
  onListo: () => void;
}) {
  const storageKey = `foco360-welcome-seen-${slug}`;
  const [show, setShow] = useState(false);
  const [ended, setEnded] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!activo) return;
    let visto = false;
    try { visto = !!window.localStorage.getItem(storageKey); } catch {}
    if (visto) { onListo(); return; }
    // Justo al entrar (el clic de "Entrar" ya habilitó el sonido).
    const t = setTimeout(() => setShow(true), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activo, storageKey]);

  // Intenta autoplay con sonido cuando se muestra. Si el navegador
  // lo bloquea (suele pasar), intenta muteado para que al menos arranque.
  useEffect(() => {
    if (!show) return;
    const v = videoRef.current;
    if (!v) return;
    v.play().catch(() => {
      v.muted = true;
      v.play().catch(() => {});
    });
  }, [show]);

  function close() {
    try {
      window.localStorage.setItem(storageKey, '1');
    } catch {}
    setShow(false);
    onListo();
  }

  if (!show) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 px-4 py-6 backdrop-blur-md animate-fade-in"
      onClick={close}
      role="dialog"
      aria-modal="true"
      aria-label="Video de bienvenida"
    >
      <div
        className="relative w-full max-w-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <video
          ref={videoRef}
          src={src}
          controls
          playsInline
          className="w-full rounded-lg shadow-2xl"
          style={{ border: `2px solid ${color}40` }}
          onEnded={() => setEnded(true)}
        />
        <div className="mt-4 flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={close}
            className="min-h-[44px] rounded-full px-7 text-[12px] font-semibold uppercase tracking-[0.2em] text-black transition-transform hover:scale-[1.02] active:scale-[0.98]"
            style={{ background: color }}
          >
            {ended ? 'Comenzar el recorrido' : 'Saltar e ir al recorrido'}
          </button>
        </div>
      </div>
    </div>
  );
}

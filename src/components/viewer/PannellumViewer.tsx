'use client';

// ============================================================
// Wrapper de Pannellum.js.
//
// Pannellum no es un paquete React; lo cargamos vía CDN (CSS+JS)
// en montaje. Esto evita problemas con SSR y reduce el bundle.
//
// IMPORTANTE de seguridad/UX: la pantalla de carga default de
// Pannellum imprime la URL del archivo (incluye credenciales
// firmadas de R2). Cubrimos eso con:
//   - strings customizados (mensaje genérico en vez de URL)
//   - overlay propio mientras la imagen no termina de cargar
//   - CSS que oculta el container de carga nativo
// ============================================================

import { useEffect, useRef, useState } from 'react';
import type { ViewerHotspot } from './TourViewer';

// API que el visor expone al padre (TourViewer) vía callback onReady.
export type PannellumHandle = {
  reset: () => void;
  toggleOrientation: () => boolean; // devuelve true si quedó activado
  getYaw: () => number | null;
};

// Tipado mínimo del global de Pannellum.
declare global {
  interface Window {
    pannellum?: {
      viewer: (
        el: string | HTMLElement,
        config: Record<string, unknown>
      ) => any;
    };
  }
}

// Escapa HTML para insertar texto del usuario sin riesgo de XSS.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PANNELLUM_CSS =
  'https://cdn.jsdelivr.net/npm/pannellum@2.5.6/build/pannellum.css';
const PANNELLUM_JS =
  'https://cdn.jsdelivr.net/npm/pannellum@2.5.6/build/pannellum.js';

// Carga el script de Pannellum una sola vez (cache global).
let loadingPromise: Promise<void> | null = null;
function loadPannellum(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.pannellum) return Promise.resolve();
  if (loadingPromise) return loadingPromise;

  loadingPromise = new Promise<void>((resolve, reject) => {
    // CSS
    if (!document.querySelector(`link[href="${PANNELLUM_CSS}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = PANNELLUM_CSS;
      document.head.appendChild(link);
    }
    // JS
    const script = document.createElement('script');
    script.src = PANNELLUM_JS;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('No se pudo cargar Pannellum'));
    document.body.appendChild(script);
  });
  return loadingPromise;
}

export function PannellumViewer({
  imageUrl,
  hotspots,
  onHotspotClick,
  brandColor = '#d4af37',
  onReady,
}: {
  imageUrl: string;
  hotspots: ViewerHotspot[];
  onHotspotClick: (h: ViewerHotspot) => void;
  brandColor?: string;
  // Callback invocado tras crear el viewer; entrega la API imperativa.
  onReady?: (handle: PannellumHandle) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<any>(null);
  // Estado de la imagen: loading | ready | error.
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    setState('loading');

    loadPannellum().then(() => {
      if (cancelled || !containerRef.current || !window.pannellum) return;

      // Destruye instancia previa antes de crear una nueva.
      try {
        viewerRef.current?.destroy?.();
      } catch {}

      // Abre un hotspot una sola vez aunque lleguen el toque y el click juntos.
      let ultimoDisparo = 0;

      // Campo de visión más abierto que se ve natural en esta pantalla:
      // horizontal (PC/tablet acostada) 120°, vertical (celular) 105° — más
      // allá en vertical, techo y piso se estiran demasiado.
      const caja = containerRef.current.getBoundingClientRect();
      const hfovAmplio = caja.width >= caja.height ? 120 : 105;
      const activarHotspot = (h: ViewerHotspot) => {
        if (Date.now() - ultimoDisparo < 900) return;
        ultimoDisparo = Date.now();
        // Info y URL no necesitan zoom ni cambio de escena.
        if (h.kind === 'info' || h.kind === 'url') {
          onHotspotClick(h);
          return;
        }
        // Navegación — transición (parte 1, "entrar"): la cámara GIRA hacia
        // el punto (sin acercarse: el encuadre se mantiene amplio) mientras la
        // imagen se desenfoca y oscurece; luego se monta el espacio siguiente.
        try {
          const v = viewerRef.current;
          v?.lookAt?.(h.pitch, h.yaw, v?.getHfov?.(), 620);
        } catch {}
        containerRef.current?.classList.add('foco-entrando');
        setTimeout(() => onHotspotClick(h), 560);
      };

      const viewer = window.pannellum.viewer(containerRef.current, {
        type: 'equirectangular',
        panorama: imageUrl,
        autoLoad: true,
        // Sin los botones +/− por defecto de Pannellum (se veían "de plantilla"):
        // el zoom sigue con pellizco (celular) y rueda del mouse (PC).
        showZoomCtrl: false,
        showFullscreenCtrl: false, // tenemos botón propio
        compass: false,
        // Encuadre AMPLIO desde el primer instante, como se tomó la foto
        // (sin zoom de entrada). El acercamiento queda a gusto de la persona:
        // pellizco en celular, rueda del mouse en PC.
        hfov: hfovAmplio,
        minHfov: 30,
        maxHfov: 120,
        // Rota lentamente cuando el usuario no interactúa 2 segundos.
        // El delay corto hace evidente que es 360° apenas carga.
        autoRotate: -2,
        autoRotateInactivityDelay: 2000,
        // Mensajes customizados: NUNCA mostrar la URL del archivo.
        // Por defecto Pannellum imprime "The file <URL>..." en errores
        // y la barra de carga; eso filtraría la firma R2.
        strings: {
          loadButtonLabel: 'Cargar tour',
          loadingLabel: 'Cargando',
          bylineLabel: '',
          noPanoramaError: 'No se pudo cargar la escena.',
          fileAccessError: 'No se pudo acceder a la escena.',
          malformedURLError: 'No se pudo cargar la escena.',
          iOS8WebGLError: 'Tu navegador no soporta WebGL.',
          genericWebGLError: 'Tu navegador no soporta WebGL.',
          textureSizeError: 'La imagen es demasiado grande para tu dispositivo.',
          unknownError: 'Error al cargar la escena.',
        },
        hotSpots: hotspots.map((h) => ({
          id: h.id,
          pitch: h.pitch,
          yaw: h.yaw,
          type: 'info',
          cssClass: 'foco-hotspot',
          // createTooltipFunc: Pannellum llama a esta función pasando el
          // div del hotspot. Inyectamos HTML propio con estilos inline —
          // garantiza visibilidad sin depender del CSS class.
          createTooltipFunc: (hotspotDiv: HTMLElement) => {
            hotspotDiv.classList.add('foco-hotspot');
            // Diseño sobrio tipo Street View / Matterport: anillo blanco sobre
            // vidrio oscuro + un solo ícono + pulso suave del color de marca.
            // (Antes: portal con la panorámica de destino de fondo + destellos +
            // rebote; en celular el efecto "hover" se comía el toque.)
            const isInfo = h.kind === 'info';
            const isUrl = h.kind === 'url';
            const color = brandColor;
            const icono = isInfo
              ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 10.5v6.5"/><circle cx="12" cy="7" r="0.9" fill="currentColor" stroke="none"/></svg>'
              : isUrl
                ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 16 16 8"/><path d="M9.5 8H16v6.5"/></svg>'
                : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m7 14.5 5-5 5 5"/></svg>';
            const texto =
              h.kind === 'navigation' && h.target_title ? h.target_title : h.label;
            hotspotDiv.setAttribute('role', 'button');
            hotspotDiv.setAttribute('aria-label', texto ? (h.kind === 'navigation' ? 'Ir a ' : '') + texto : 'Punto de interés');
            hotspotDiv.innerHTML =
              '<div class="fh" style="--fh-color:' + color + '">' +
              '<span class="fh-sombra"></span>' +
              '<span class="fh-halo"></span>' +
              '<span class="fh-aro"></span>' +
              '<span class="fh-boton">' + icono + '</span>' +
              (texto ? '<span class="fh-etiqueta"><i></i>' + escapeHtml(texto) + '</span>' : '') +
              '</div>';

            // TOQUE ROBUSTO en celular: no dependemos solo del "click" de
            // Pannellum (en algunos teléfonos el visor se lo queda para girar la
            // vista y el toque no hacía nada → solo se veía la 1.ª escena).
            // Un toque corto y quieto sobre el círculo = abrir.
            // Se escuchan los eventos TÁCTILES (touchend siempre llega al
            // elemento tocado, aunque el visor capture el dedo para girar) y,
            // de respaldo, los de puntero.
            let x0 = 0, y0 = 0, t0 = 0;
            const empieza = (x: number, y: number) => { x0 = x; y0 = y; t0 = Date.now(); };
            const termina = (x: number, y: number, e: Event) => {
              if (!t0 || Math.hypot(x - x0, y - y0) > 12 || Date.now() - t0 > 700) return;
              t0 = 0;
              e.preventDefault();
              e.stopPropagation();
              activarHotspot(h);
            };
            hotspotDiv.addEventListener('touchstart', (e: TouchEvent) => {
              const t = e.changedTouches[0];
              if (t) empieza(t.clientX, t.clientY);
            }, { passive: true });
            hotspotDiv.addEventListener('touchend', (e: TouchEvent) => {
              const t = e.changedTouches[0];
              if (t) termina(t.clientX, t.clientY, e);
            });
            hotspotDiv.addEventListener('pointerdown', (e: PointerEvent) => {
              if (e.pointerType !== 'mouse') empieza(e.clientX, e.clientY);
            });
            hotspotDiv.addEventListener('pointerup', (e: PointerEvent) => {
              if (e.pointerType !== 'mouse') termina(e.clientX, e.clientY, e);
            });
          },
          clickHandlerFunc: () => activarHotspot(h),
        })),
        crossOrigin: 'anonymous',
      });

      viewerRef.current = viewer;

      // Entregamos API imperativa al padre.
      onReady?.({
        reset: () => {
          try {
            viewerRef.current?.lookAt?.(0, 0, hfovAmplio, 600);
          } catch {}
        },
        toggleOrientation: () => {
          try {
            const v = viewerRef.current;
            if (!v) return false;
            if (v.isOrientationActive?.()) {
              v.stopOrientation?.();
              return false;
            }
            v.startOrientation?.();
            return true;
          } catch {
            return false;
          }
        },
        getYaw: () => {
          try {
            return viewerRef.current?.getYaw?.() ?? null;
          } catch {
            return null;
          }
        },
      });

      // Pannellum dispara 'load' cuando termina de procesar la pano.
      viewer.on?.('load', () => {
        if (cancelled) return;
        // Transición (parte 2, "llegar"): el velo desenfocado se desvanece y
        // el espacio aparece ya amplio (sin animación de zoom).
        setState('ready');
      });
      viewer.on?.('error', () => {
        if (!cancelled) setState('error');
      });
    }).catch(() => {
      if (!cancelled) setState('error');
    });

    return () => {
      cancelled = true;
      try {
        viewerRef.current?.destroy?.();
      } catch {}
      viewerRef.current = null;
    };
    // Cambiar imageUrl recrea el visor (es lo que queremos).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageUrl]);

  return (
    <>
      {/* Overlay propio: cubre la pantalla de carga nativa de Pannellum
          (que muestra la URL del archivo). Se desvanece cuando 'load'. */}
      <div
        className={`pointer-events-none absolute inset-0 z-10 flex items-center justify-center overflow-hidden bg-black transition-opacity duration-[1100ms] ease-out ${
          state === 'ready' ? 'opacity-0' : 'opacity-100'
        }`}
        aria-hidden={state === 'ready'}
      >
        {/* Velo: la MISMA imagen del espacio, desenfocada (ya está en caché por
            la precarga) → en vez de pantalla negra con "cargando", se ve el
            espacio llegando y enfocándose. */}
        {imageUrl && state !== 'error' && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover"
            style={{ filter: 'blur(18px) brightness(0.7) saturate(1.1)' }}
            draggable={false}
          />
        )}
        {state === 'error' ? (
          <p className="relative text-sm text-white/70">
            No se pudo cargar este espacio. Intenta de nuevo en un momento.
          </p>
        ) : (
          <div className="relative h-px w-28 overflow-hidden rounded-full bg-white/15">
            <div className="foco-carga-linea absolute inset-y-0 w-1/3 rounded-full" style={{ background: brandColor }} />
          </div>
        )}
      </div>

      <div
        ref={containerRef}
        className="foco-pano-cursor absolute inset-0 h-full w-full bg-black"
        aria-label="Visor 360°"
      />

      {/* Globales:
          - Ocultar load-screen y error nativo de Pannellum (filtran URL firmada).
          - Estilizar hotspots como flecha dorada animada (foco-hotspot). */}
      <style jsx global>{`
        .pnlm-load-box,
        .pnlm-load-button {
          display: none !important;
        }
        .pnlm-error-msg {
          display: none !important;
        }

        /* Transición entre espacios (parte 1): al tocar un aro, la vista gira
           hacia él y se desenfoca/oscurece levemente antes del cambio
           (sin acercamiento: el encuadre siempre amplio). */
        .foco-pano-cursor {
          transition: filter 0.62s ease;
        }
        .foco-pano-cursor.foco-entrando {
          filter: blur(6px) brightness(0.72);
        }
        /* Línea dorada de carga (en lugar del círculo girando) */
        .foco-carga-linea { animation: focoCarga 1.15s cubic-bezier(0.4, 0, 0.2, 1) infinite; }
        @keyframes focoCarga { 0% { left: -35%; } 100% { left: 100%; } }
        @media (prefers-reduced-motion: reduce) {
          .foco-pano-cursor { transition: none; }
          .foco-pano-cursor.foco-entrando { filter: brightness(0.6); }
        }

        /* ====== Hotspots — acabado "joya" (inmobiliaria de lujo) ======
           Pannellum posiciona .pnlm-hotspot-base con transform: aquí NO se toca. */
        .pnlm-hotspot-base.foco-hotspot {
          width: 72px !important;
          height: 72px !important;
          margin-left: -36px !important;
          margin-top: -36px !important;
          background: transparent !important;
          border: none !important;
          cursor: pointer !important;
          visibility: visible !important;
          opacity: 1 !important;
          pointer-events: auto !important;
          -webkit-tap-highlight-color: transparent;
          touch-action: manipulation;
        }
        .foco-hotspot .fh {
          position: relative;
          width: 72px;
          height: 72px;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        /* Sombra elíptica: "asienta" el punto en el espacio */
        .foco-hotspot .fh-sombra {
          position: absolute;
          left: 50%;
          top: 60px;
          width: 36px;
          height: 9px;
          transform: translateX(-50%);
          border-radius: 50%;
          background: radial-gradient(closest-side, rgba(0, 0, 0, 0.5), transparent);
          pointer-events: none;
        }
        /* Halo que respira, muy tenue */
        .foco-hotspot .fh-halo {
          position: absolute;
          inset: 2px;
          border-radius: 50%;
          background: radial-gradient(closest-side, color-mix(in srgb, var(--fh-color) 38%, transparent), transparent);
          animation: fhRespira 3.4s ease-in-out infinite;
          pointer-events: none;
        }
        /* Aro dorado EN MOVIMIENTO (llama la atención sin perder elegancia):
           - una estela de luz que lo recorre (::before)
           - una onda dorada que sale y se desvanece (::after)
           - un latido suave del aro */
        .foco-hotspot .fh-aro {
          position: absolute;
          inset: 9px;
          border-radius: 50%;
          border: 1.5px solid color-mix(in srgb, var(--fh-color) 55%, transparent);
          animation: fhLatido 2.4s ease-in-out infinite;
          pointer-events: none;
        }
        .foco-hotspot .fh-aro::before {
          content: '';
          position: absolute;
          inset: -2px;
          border-radius: 50%;
          background: conic-gradient(from 0deg,
            transparent 0deg,
            transparent 140deg,
            color-mix(in srgb, var(--fh-color) 55%, transparent) 220deg,
            var(--fh-color) 300deg,
            #fffbea 342deg,
            transparent 360deg);
          -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2.5px));
          mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2.5px));
          filter: drop-shadow(0 0 5px var(--fh-color));
          animation: fhGira 2.6s linear infinite;
        }
        .foco-hotspot .fh-aro::after {
          content: '';
          position: absolute;
          inset: -1.5px;
          border-radius: 50%;
          border: 1.5px solid var(--fh-color);
          box-shadow: 0 0 10px color-mix(in srgb, var(--fh-color) 60%, transparent);
          animation: fhOnda 2.4s cubic-bezier(0.2, 0.7, 0.2, 1) infinite;
        }
        /* Centro de vidrio esmerilado con borde fino y brillo interior */
        .foco-hotspot .fh-boton {
          position: relative;
          width: 40px;
          height: 40px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          color: #fff;
          background:
            radial-gradient(circle at 30% 22%, rgba(255, 255, 255, 0.2), rgba(255, 255, 255, 0) 56%),
            linear-gradient(160deg, rgba(34, 30, 24, 0.82), rgba(8, 8, 8, 0.82));
          -webkit-backdrop-filter: blur(10px) saturate(150%);
          backdrop-filter: blur(10px) saturate(150%);
          border: 1px solid rgba(255, 255, 255, 0.42);
          box-shadow:
            0 10px 24px rgba(0, 0, 0, 0.45),
            inset 0 1px 0 rgba(255, 255, 255, 0.3),
            inset 0 0 0 3px rgba(212, 175, 55, 0.12);
          transition: transform 0.35s cubic-bezier(0.2, 0.7, 0.2, 1), color 0.3s ease;
        }
        .foco-hotspot .fh-boton svg {
          width: 22px;
          height: 22px;
          filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.6));
        }
        /* Nombre del destino en Cinzel, versalitas espaciadas, punto dorado */
        .foco-hotspot .fh-etiqueta {
          position: absolute;
          top: 74px;
          left: 50%;
          transform: translateX(-50%);
          display: inline-flex;
          align-items: center;
          gap: 7px;
          white-space: nowrap;
          max-width: 220px;
          overflow: hidden;
          text-overflow: ellipsis;
          padding: 6px 13px 6px 11px;
          border-radius: 999px;
          background: linear-gradient(180deg, rgba(20, 20, 20, 0.74), rgba(8, 8, 8, 0.74));
          -webkit-backdrop-filter: blur(10px);
          backdrop-filter: blur(10px);
          border: 1px solid rgba(255, 255, 255, 0.14);
          box-shadow: 0 8px 20px rgba(0, 0, 0, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.08);
          color: #f7f3ea;
          font: 600 10.5px/1.2 Cinzel, Georgia, serif;
          letter-spacing: 0.16em;
          text-transform: uppercase;
          pointer-events: none;
        }
        .foco-hotspot .fh-etiqueta i {
          width: 5px;
          height: 5px;
          flex: none;
          border-radius: 50%;
          background: var(--fh-color);
          box-shadow: 0 0 6px var(--fh-color);
        }
        .foco-hotspot:active .fh-boton { transform: scale(0.92); }
        /* Al pasar el mouse (solo equipos con mouse): el centro se llena de dorado */
        @media (hover: hover) and (pointer: fine) {
          .pnlm-hotspot-base.foco-hotspot:hover .fh-boton {
            transform: scale(1.08);
            background: radial-gradient(circle at 32% 24%, rgba(255, 255, 255, 0.45), rgba(255, 255, 255, 0) 60%), var(--fh-color);
            color: #141414;
          }
          .pnlm-hotspot-base.foco-hotspot:hover .fh-boton svg { filter: none; }
          .pnlm-hotspot-base.foco-hotspot:hover .fh-aro::before { animation-duration: 1.2s; }
        }
        @keyframes fhGira { to { transform: rotate(360deg); } }
        @keyframes fhOnda {
          0% { transform: scale(1); opacity: 0.9; }
          75%, 100% { transform: scale(1.85); opacity: 0; }
        }
        @keyframes fhLatido {
          0%, 100% { transform: scale(1); }
          50% { transform: scale(1.06); }
        }
        @keyframes fhRespira {
          0%, 100% { transform: scale(0.82); opacity: 0.55; }
          50% { transform: scale(1.08); opacity: 1; }
        }
        @media (prefers-reduced-motion: reduce) {
          .foco-hotspot .fh-aro, .foco-hotspot .fh-aro::before, .foco-hotspot .fh-aro::after, .foco-hotspot .fh-halo { animation: none; }
        }

        /* Cursor "agarrar" sobre la panorámica */
        .foco-pano-cursor,
        .foco-pano-cursor canvas {
          cursor: grab !important;
        }
        .foco-pano-cursor:active,
        .foco-pano-cursor canvas:active {
          cursor: grabbing !important;
        }
      `}</style>
    </>
  );
}

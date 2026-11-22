"use client";

import Image from "next/image";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDown } from "lucide-react";
import { prica } from "@/content/home";
import { Accent, CallButton, ICON, ViberButton, WRAP } from "./ui";

/*
 * "Mobilni tim u Sarajevu": film koji vodi skrol, u fazonu remedy-agency.com.
 * Visoka sekcija, unutra sticky pozornica 100svh: three.js priča (process-scene.ts) preko
 * cijelog ekrana, staklena uvodna kartica pa kartica po sceni, segmentirana traka, preskoči.
 *
 *   p: 0 ── UVOD ──┬── 7 × KORAK ──┬── KRAJ ── 1
 *   s:      0      0               7          7
 *
 * Skrol i na mobitelu i na desktopu. "Smanji animacije": mirna verzija bez pinovanja i WebGL-a.
 */

const N = prica.length;
const INTRO = 0.07;
const OUTRO = 0.04;
const STAGE_LEN = (1 - INTRO - OUTRO) / N;

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Smootherstep rampa x između a i b. */
const seg = (x: number, a: number, b: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const stageCoord = (p: number) => clamp((p - INTRO) / STAGE_LEN, 0, N);
/** -1 dok stoji uvod, inače 0..6. */
const stageIndex = (p: number) => (p < INTRO * 0.75 ? -1 : Math.min(N - 1, Math.floor(stageCoord(p))));
const pad = (n: number) => String(n).padStart(2, "0");

/** Nebo po sceni: kvar, poziv, dolazak, preuzimanje, servis, povratak, radi. */
const NEBO = [
  "from-[#071a33] to-[#10335c]",
  "from-[#0b2342] to-[#1a4a80]",
  "from-[#0f3463] to-[#2a6bb5]",
  "from-[#113a6d] to-[#3172c0]",
  "from-[#0a1d36] to-[#12325c]",
  "from-[#0f3463] to-[#2a6bb5]",
  "from-[#1b4f8f] to-[#3d8ae0]",
];

const GLASS =
  "rounded-[24px] border border-white/10 bg-navy-900/55 shadow-[0_24px_60px_-24px_rgb(0_0_0/0.55)] backdrop-blur-xl md:rounded-[32px]";

/* prefers-reduced-motion kao vanjski store (server = animacije dozvoljene, hidratacija stabilna) */
const RM_QUERY = "(prefers-reduced-motion: reduce)";
function subscribeRM(cb: () => void) {
  const mq = window.matchMedia(RM_QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
const useReducedMotion = () =>
  useSyncExternalStore(
    subscribeRM,
    () => window.matchMedia(RM_QUERY).matches,
    () => false,
  );

export function ProcessFilm() {
  return useReducedMotion() ? <FilmStatic /> : <FilmPinned />;
}

function StageLabel({ k }: { k: number }) {
  return (
    <p className="inline-flex items-center gap-2 text-[12px] font-medium tracking-[0.12em] text-amber-500 uppercase md:text-[13px]">
      <span aria-hidden className="h-2 w-3.5 rounded-full bg-gradient-to-r from-amber-500 from-50% to-white to-50%" />
      {pad(k + 1)} · {prica[k].kratko}
    </p>
  );
}

function IntroCopy() {
  return (
    <>
      <ul className="flex flex-wrap gap-1.5 md:gap-2" aria-label="Kako radi">
        {["Kako radi", "Besplatna dijagnostika", "Cijelo Sarajevo"].map((chip, i) => (
          <li
            key={chip}
            className={`rounded-full px-3 py-1 text-[12px] font-medium md:text-[13px] ${i === 0 ? "bg-amber-500 text-navy-900" : "border border-white/15 bg-white/5 text-white/75"}`}
          >
            {chip}
          </li>
        ))}
      </ul>
      <h2 id="kako-radi-naslov" className="mt-4 text-[38px] leading-[1.02] text-white md:mt-6 md:text-[64px] xl:text-[76px]">
        <Accent text="Mobilni tim u Sarajevu" accent="Mobilni tim" />
      </h2>
      <p className="mt-3 max-w-[480px] text-[16px] leading-relaxed text-white/70 md:mt-5 md:text-[18px]">
        Od poziva do popravljenog uređaja. Vi ne nosite ništa, a cijenu znate prije nego što počnemo.
      </p>
    </>
  );
}

function FilmPinned() {
  const sectionRef = useRef<HTMLElement>(null);
  const pinRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const introRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLParagraphElement>(null);
  const fillRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const raw = useRef(0);
  const smooth = useRef(0);
  const stageRef = useRef(-1);
  const [stage, setStage] = useState(-1);
  const [near, setNear] = useState(false);
  const [ready, setReady] = useState(false);

  /* Skrol → napredak (rAF dok je sekcija blizu; React state samo kad se promijeni scena) */
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    let raf = 0;
    let last = performance.now();
    let first = true;
    let running = false;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const pin = pinRef.current;
      if (!pin) return;
      const rect = el.getBoundingClientRect();
      const total = rect.height - pin.offsetHeight;
      const p = total > 0 ? clamp(-rect.top / total) : 0;
      raw.current = p;
      if (first) {
        smooth.current = p;
        first = false;
      } else {
        smooth.current += (p - smooth.current) * (1 - Math.exp(-5.5 * dt));
        if (Math.abs(p - smooth.current) < 1e-5) smooth.current = p;
      }
      const sp = smooth.current;

      // uvodna kartica odlazi kad krene scena 01
      const intro = introRef.current;
      if (intro) {
        const o = 1 - seg(sp, 0.012, 0.055);
        intro.style.opacity = String(o);
        intro.style.transform = `translate3d(0, ${(-48 * (1 - o)).toFixed(2)}px, 0) scale(${(1 - 0.03 * (1 - o)).toFixed(4)})`;
        intro.style.visibility = o < 0.01 ? "hidden" : "visible";
      }
      const hint = hintRef.current;
      if (hint) hint.style.opacity = String(1 - seg(sp, 0.003, 0.025));

      const s = stageCoord(sp);
      fillRefs.current.forEach((f, k) => {
        if (f) f.style.transform = `scaleX(${clamp(s - k).toFixed(4)})`;
      });

      const st = stageIndex(sp);
      if (st !== stageRef.current) {
        stageRef.current = st;
        setStage(st);
      }
    };
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting && !running) {
          running = true;
          last = performance.now();
          raf = requestAnimationFrame(tick);
        } else if (!e.isIntersecting && running) {
          running = false;
          cancelAnimationFrame(raf);
        }
      },
      { rootMargin: "200px 0px" },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, []);

  /* three.js se učitava tek kad je sekcija ekran daleko (ne opterećuje prvi prikaz naslovne) */
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin: "100% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let dispose: (() => void) | undefined;
    import("./process-scene")
      .then(({ mountProcessScene }) => {
        if (disposed) return;
        try {
          dispose = mountProcessScene({
            canvas,
            steps: N,
            zoom: 1.08,
            // scena sama prigušuje napredak, zato dobija sirovi skrol
            getProgress: () => stageCoord(raw.current) / N,
            // desktop: radnja desno od teksta; mobitel: gore, iznad kartice (uvodna je viša)
            offset: (w) =>
              w >= 1024 ? [lerp(0.13, 0.17, clamp((w - 1024) / 600)), 0.02] : [0, lerp(0.24, 0.17, seg(smooth.current, 0, INTRO))],
          }).dispose;
          setReady(true);
        } catch {
          /* bez WebGL-a ostaju 3D ilustracije */
        }
      })
      .catch(() => {});
    return () => {
      disposed = true;
      dispose?.();
      setReady(false);
    };
  }, [near]);

  const scrollToP = (p: number) => {
    const el = sectionRef.current;
    const pin = pinRef.current;
    if (!el || !pin) return;
    const top = el.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: top + (el.offsetHeight - pin.offsetHeight) * p, behavior: "smooth" });
  };
  const goTo = (k: number) => scrollToP(INTRO + STAGE_LEN * (k + 0.12));
  const skip = () => {
    const el = sectionRef.current;
    if (!el) return;
    window.scrollTo({ top: el.getBoundingClientRect().bottom + window.scrollY - 80, behavior: "smooth" });
  };

  const sky = Math.max(0, stage);

  return (
    <section ref={sectionRef} id="kako-radi" aria-labelledby="kako-radi-naslov" className="full-bleed relative h-[680vh] lg:h-[760vh]">
      <div ref={pinRef} className="sticky top-0 h-[100svh] overflow-hidden bg-navy-900">
        {/* Nebo (mijenja se po sceni) */}
        {NEBO.map((c, i) => (
          <div
            key={c + i}
            aria-hidden
            className={`absolute inset-0 bg-gradient-to-b ${c} transition-opacity duration-1000 ease-out ${i === sky ? "opacity-100" : "opacity-0"}`}
          />
        ))}

        {/* 3D ilustracija dok se scena ne učita (ili bez WebGL-a) */}
        <div aria-hidden className={`absolute inset-0 transition-opacity duration-700 ${ready ? "opacity-0" : "opacity-100"}`}>
          <div className="absolute inset-x-0 top-[12%] grid h-[42%] place-items-center lg:inset-y-0 lg:right-0 lg:left-[42%] lg:h-full">
            {prica.map((s, i) => (
              <Image
                key={s.kratko}
                src={`/img/3d/${s.poster}.webp`}
                alt=""
                width={560}
                height={560}
                sizes="(min-width: 1024px) 420px, 60vw"
                className={`absolute h-[78%] w-auto object-contain transition-[opacity,transform] duration-500 ease-out lg:h-[46%] ${i === sky ? "scale-100 opacity-100" : "scale-[0.94] opacity-0"}`}
              />
            ))}
          </div>
        </div>

        <canvas
          ref={canvasRef}
          aria-hidden
          className={`pointer-events-none absolute inset-0 block h-full w-full transition-opacity duration-[1200ms] ease-out ${ready ? "opacity-100" : "opacity-0"}`}
        />

        {/* Sjena za čitljivost teksta (dolje na mobitelu, lijevo na desktopu) */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[linear-gradient(0deg,rgb(0_20_45/0.8),rgb(0_20_45/0.35)_38%,transparent_60%)] lg:bg-[linear-gradient(90deg,rgb(0_20_45/0.7),rgb(0_20_45/0.25)_34%,transparent_52%)]"
        />

        {/* Tekst */}
        <div className="pointer-events-none absolute inset-0">
          <div className={`${WRAP} flex h-full flex-col pt-[80px] pb-[160px] md:pt-28 md:pb-[124px]`}>
            <div className="grid flex-1 items-end lg:items-center">
              <div ref={introRef} className="pointer-events-auto col-start-1 row-start-1 max-w-[600px] self-end will-change-transform lg:self-center">
                <div className={`${GLASS} p-5 md:p-9 xl:p-11`}>
                  <IntroCopy />
                  <div className="mt-7 hidden flex-wrap gap-3 md:flex">
                    <CallButton />
                    <ViberButton variant="glass" poruka="Zdravo, treba mi servis računara." />
                  </div>
                </div>
              </div>

              {prica.map((s, k) => {
                const on = k === stage;
                return (
                  <div
                    key={s.kratko}
                    aria-hidden={!on}
                    className={`col-start-1 row-start-1 max-w-[440px] self-end transition-[opacity,transform] duration-[550ms] ease-[cubic-bezier(.16,1,.3,1)] lg:self-center ${
                      on ? "pointer-events-auto translate-y-0 opacity-100" : k < stage ? "-translate-y-4 opacity-0" : "translate-y-[22px] opacity-0"
                    }`}
                  >
                    <div className={`${GLASS} p-5 md:p-8`}>
                      <div className={`transition-[filter] duration-[550ms] ${on ? "[filter:blur(0px)]" : "[filter:blur(8px)]"}`}>
                        <StageLabel k={k} />
                        <h3 className="mt-3 text-[30px] leading-[1.04] text-white md:mt-4 md:text-[46px]">
                          <Accent text={s.naslov} accent={s.akcent} />
                        </h3>
                        <p className="mt-2.5 text-[16px] leading-relaxed text-white/75 md:mt-4 md:text-[17px]">{s.opis}</p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Dno: preskoči, skrolajte, brojač, traka po scenama (na mobitelu iznad trake Pozovi/Viber) */}
          <div className="absolute inset-x-0 bottom-[calc(78px+env(safe-area-inset-bottom))] md:bottom-0 md:pb-6">
            <div className={WRAP}>
              <div className="relative mb-3 flex items-center justify-between gap-3 md:mb-4">
                <button
                  type="button"
                  onClick={skip}
                  className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-white/10 bg-navy-900/55 px-4 py-2 text-[13px] font-medium text-white backdrop-blur-xl transition-colors hover:bg-white/10"
                >
                  Preskoči
                  <ArrowDown size={14} strokeWidth={ICON} aria-hidden />
                </button>
                <p ref={hintRef} className="flex items-center gap-2 text-[13px] text-white/70 sm:absolute sm:left-1/2 sm:-translate-x-1/2">
                  Skrolajte
                  <ArrowDown size={14} strokeWidth={ICON} aria-hidden className="animate-bounce" />
                </p>
                <p className="hidden text-[13px] text-white/55 tabular-nums sm:block" aria-live="polite">
                  <span className="text-white">{pad(stage + 1)}</span> / {pad(N)}
                </p>
              </div>
              <ol className="grid grid-cols-7 gap-1.5 md:gap-2">
                {prica.map((s, k) => (
                  <li key={s.kratko}>
                    <button
                      type="button"
                      onClick={() => goTo(k)}
                      aria-label={`Korak ${k + 1}: ${s.kratko}`}
                      className="group pointer-events-auto block w-full py-1.5 text-left"
                    >
                      <span
                        className={`mb-2 hidden truncate text-[12px] font-medium tracking-wide transition-colors duration-500 md:block ${
                          k === stage ? "text-amber-500" : "text-white/50 group-hover:text-white"
                        }`}
                      >
                        {pad(k + 1)} {s.kratko}
                      </span>
                      <span className="block h-[3px] overflow-hidden rounded-full bg-white/15">
                        <span
                          ref={(el) => {
                            fillRefs.current[k] = el;
                          }}
                          className="block h-full origin-left rounded-full bg-amber-500"
                          style={{ transform: "scaleX(0)" }}
                        />
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** "Smanji animacije": bez pinovanja i WebGL-a, isti tekst i 3D ilustracije. */
function FilmStatic() {
  return (
    <section
      id="kako-radi"
      aria-labelledby="kako-radi-naslov"
      className="relative overflow-hidden rounded-[24px] bg-navy-900 px-5 py-12 md:rounded-[32px] md:px-12 md:py-16"
    >
      <div className="max-w-[640px]">
        <IntroCopy />
      </div>
      <ol className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {prica.map((s, k) => (
          <li key={s.kratko} className="rounded-[20px] bg-navy-800 p-6">
            <Image src={`/img/3d/${s.poster}.webp`} alt="" width={560} height={560} sizes="120px" className="mb-4 h-24 w-auto" />
            <StageLabel k={k} />
            <h3 className="mt-3 text-[24px] leading-[1.1] text-white">
              <Accent text={s.naslov} accent={s.akcent} />
            </h3>
            <p className="mt-2 text-[15px] leading-relaxed text-white/70">{s.opis}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

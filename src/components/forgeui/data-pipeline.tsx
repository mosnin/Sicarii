"use client";

import gsap from "gsap";
import { cn } from "@/lib/utils";
import { useGSAP } from "@gsap/react";
import { Checkmark, Database, Globe, SpinnerArc } from "@/components/jiggicons";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

const useIsoLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function FitScale({
  width,
  height,
  children,
}: {
  width: number;
  height: number;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);

  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setScale(Math.min(1, w / width));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);

  return (
    <div
      ref={ref}
      className="relative flex w-full justify-center overflow-hidden"
      style={{ height: (scale || 1) * height, visibility: scale ? "visible" : "hidden" }}
    >
      <div
        className="relative shrink-0"
        style={{ width: width * scale, height: height * scale }}
      >
        <div
          className="absolute top-0 left-0"
          style={{
            width,
            height,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

const DataPipeline = ({
  labelHead = "Processing",
  label1 = "Filter",
  label2 = "Transform",
  label3 = "Refine",
}: {
  labelHead?: string;
  label1?: string;
  label2?: string;
  label3?: string;
}) => {
  const topBarsRef = useRef<HTMLDivElement[]>([]);
  const bottomBarsRef = useRef<HTMLDivElement[]>([]);
  const spinnerRef = useRef(null);
  const loader1Ref = useRef(null);
  const circle1Ref = useRef(null);
  const check1Ref = useRef(null);
  const loader2Ref = useRef(null);
  const circle2Ref = useRef(null);
  const check2Ref = useRef(null);
  const loader3Ref = useRef(null);
  const circle3Ref = useRef(null);
  const check3Ref = useRef(null);
  const firstBoxRef = useRef(null);
  const secondBoxRef = useRef(null);

  useGSAP(() => {
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ repeat: -1, repeatDelay: 1.2 });

      tl.to(firstBoxRef.current, {
        boxShadow: "0px 0px 5px 2px rgba(104, 211, 145, 1)",
        duration: 1.5,
        delay: 0.2,
      });
      tl.to(
        topBarsRef.current,
        {
          backgroundColor: "#22c55e",
          stagger: 0.12,
          duration: 0.3,
        },
        "start",
      );
      tl.to(
        spinnerRef.current,
        {
          rotation: 1500,
          ease: "power1.inOut",
          duration: 8,
        },
        "-=0.6",
      );
      tl.to(
        loader1Ref.current,
        { strokeDashoffset: 0, duration: 2, ease: "power1.inOut" },
        "<",
      );
      tl.to(
        circle1Ref.current,
        { opacity: 1, duration: 0.3, ease: "power2.out", delay: 2 },
        "<",
      );
      tl.to(
        check1Ref.current,
        { opacity: 1, duration: 0.3, ease: "power2.out" },
        "<",
      );
      tl.to(
        loader2Ref.current,
        { strokeDashoffset: 0, duration: 2, delay: 0.3, ease: "power1.inOut" },
        "<",
      );
      tl.to(
        circle2Ref.current,
        { opacity: 1, duration: 0.3, ease: "power2.out", delay: 2 },
        "<",
      );
      tl.to(
        check2Ref.current,
        { opacity: 1, duration: 0.3, ease: "power2.out" },
        "<",
      );
      tl.to(
        loader3Ref.current,
        { strokeDashoffset: 0, duration: 2, delay: 0.3, ease: "power1.inOut" },
        "<",
      );
      tl.to(
        circle3Ref.current,
        { opacity: 1, duration: 0.3, ease: "power2.out", delay: 2 },
        "<",
      );
      tl.to(
        check3Ref.current,
        { opacity: 1, duration: 0.3, ease: "power2.out" },
        "<",
      );
      tl.to({}, { duration: 0.5 });
      tl.to(
        bottomBarsRef.current,
        { backgroundColor: "#22c55e", stagger: 0.12, duration: 0.3 },
        "end",
      );
      tl.to(secondBoxRef.current, {
        boxShadow: "0px 0px 5px 2px rgba(104, 211, 145, 1)",
        duration: 1.5,
      });
    });

    return () => ctx.revert();
  }, []);

  return (
    <FitScale width={400} height={180}>
      <div className="mx-auto flex h-45 w-full max-w-80 items-center gap-1 px-1 sm:max-w-100">
        <GlowingBox
          icon={<Globe className="size-12 text-primary" animate="none" />}
          boxRef={firstBoxRef}
        />

        <div className="flex gap-px">
          {[4, 6, 6, 6, 6].map((width, idx) => (
            <div
              key={idx}
              ref={(el) => {
                if (el) topBarsRef.current[idx] = el;
              }}
              className={cn(
                "h-2 bg-neutral-300 dark:bg-neutral-700",
                width === 4 ? "w-1" : "w-1.5",
              )}
            />
          ))}
        </div>

        <div
          className={cn(
            "flex h-32.25 w-28 flex-col sm:w-45",
            "divide-y overflow-hidden rounded-md",
            "border border-neutral-300 dark:border-neutral-800",
          )}
        >
          <div className="flex items-center gap-1.5 bg-linear-to-br from-neutral-50 to-[#ededed] px-1 py-1.5 dark:from-neutral-800 dark:to-[#101010]">
            <span ref={spinnerRef}>
              <SpinnerArc animate="none" className="text-primary/70 size-3.5" />
            </span>
            <p className="text-[12px] text-neutral-600 dark:text-neutral-400">
              {labelHead}
            </p>
          </div>
          <ProgressStep
            label={label1}
            loaderRef={loader1Ref}
            circleRef={circle1Ref}
            checkRef={check1Ref}
          />
          <ProgressStep
            label={label2}
            loaderRef={loader2Ref}
            circleRef={circle2Ref}
            checkRef={check2Ref}
          />
          <ProgressStep
            label={label3}
            loaderRef={loader3Ref}
            circleRef={circle3Ref}
            checkRef={check3Ref}
          />
        </div>

        <div className="flex gap-px">
          {[4, 6, 6, 6].map((width, idx) => (
            <div
              key={idx}
              ref={(el) => {
                if (el) bottomBarsRef.current[idx] = el;
              }}
              className={cn(
                "h-0.5 bg-neutral-300 dark:bg-neutral-700",
                width === 4 ? "w-1" : "w-1.5",
              )}
            />
          ))}
        </div>

        <GlowingBox
          icon={<Database className="size-16 scale-[1.4] text-primary" animate="none" />}
          boxRef={secondBoxRef}
        />
      </div>
    </FitScale>
  );
};

export default DataPipeline;

type ProgressStepProps = {
  label: string;
  loaderRef?: React.Ref<SVGCircleElement>;
  circleRef?: React.Ref<SVGCircleElement>;
  checkRef?: React.Ref<HTMLDivElement>;
};

type GlowingBoxProps = {
  icon: React.ReactNode;
  boxRef?: React.Ref<HTMLDivElement>;
};

function ProgressStep({
  label,
  loaderRef,
  circleRef,
  checkRef,
}: ProgressStepProps) {
  return (
    <div className="text-primary/90 flex items-center justify-between bg-linear-to-r from-neutral-50 to-[#ededed] px-2 py-1.5 text-[13px] font-medium dark:from-[#1e1e1e] dark:to-[#141414]">
      <p>{label}</p>
      <div className="relative">
        <svg width="20" height="20" className="-rotate-90">
          <circle
            ref={loaderRef}
            cx="10"
            cy="10"
            r="4.5"
            stroke="#22c55e"
            strokeWidth="2"
            fill="transparent"
            strokeDasharray="29"
            strokeDashoffset="29"
          />
          <circle
            ref={circleRef}
            cx="10"
            cy="10"
            r="4.5"
            fill="#22c55e"
            className="opacity-0"
          />
        </svg>
        <div
          ref={checkRef}
          className="text-background absolute inset-0 flex items-center justify-center opacity-0"
        >
          <Checkmark animate="none" className="size-2" />
        </div>
      </div>
    </div>
  );
}

const GlowingBox = ({ icon, boxRef }: GlowingBoxProps) => {
  return (
    <div
      ref={boxRef}
      style={{ boxShadow: "0px 0px 5px 2px rgba(104, 211, 145, 0)" }}
      className={cn(
        "flex size-16 items-center justify-center rounded-md p-2",
        "border border-neutral-300 dark:border-neutral-800",
        "bg-linear-to-b from-neutral-300 to-neutral-100 dark:from-neutral-700 dark:to-neutral-900",
      )}
    >
      {icon}
    </div>
  );
};


'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

type AnimatedBentoCardProps = {
  children: ReactNode;
  className?: string;
  id?: string;
  as?: 'section' | 'div';
  delay?: number;
};

export function AnimatedBentoCard({
  children,
  className = '',
  id,
  as: Element = 'section',
  delay = 0,
}: AnimatedBentoCardProps) {
  const ref = useRef<HTMLElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const node = ref.current;

    if (!node) {
      return;
    }

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setIsVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setIsVisible(true);
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -10% 0px', threshold: 0.14 },
    );

    observer.observe(node);

    return () => observer.disconnect();
  }, []);

  return (
    <Element
      className={`vm-bento-reveal rounded-[24px] border border-[#111827]/10 bg-[#FFF5E6]/80 p-5 shadow-[0_1px_0_rgba(255,255,255,0.72)_inset,0_14px_40px_rgba(66,42,24,0.08)] transition duration-200 hover:-translate-y-1 hover:border-[#80A1C1]/40 hover:shadow-[0_1px_0_rgba(255,255,255,0.78)_inset,0_20px_48px_rgba(66,42,24,0.12)] sm:rounded-[32px] sm:p-7 ${isVisible ? 'is-visible' : ''} ${className}`}
      id={id}
      ref={ref as React.RefObject<HTMLDivElement & HTMLElement>}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </Element>
  );
}

"use client";

import { useEffect } from "react";
import { applySounds, subscribeSounds } from "@/lib/sounds";

/** Applies the person's Sounds preference on every page, and follows changes
 *  made in another tab. Renders nothing. */
export function SoundsPreference() {
  useEffect(() => {
    applySounds();
    return subscribeSounds(() => applySounds());
  }, []);
  return null;
}

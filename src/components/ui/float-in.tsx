import type { ReactNode } from "react";

// Render the same markup on both sides of hydration, including reduced motion.
export function FloatIn({children,className}:{children:ReactNode;className?:string;delay?:number}){
  return <div className={className}>{children}</div>;
}

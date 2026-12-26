import { CohortBuilder } from "@/components/prospecting/cohort-builder";

export const dynamic = "force-dynamic";

// Companies by the website signals they carry now: filter, export, save as a segment.
export default function CohortsPage() {
  return (
    <div className="pb-12">
      {/* The view header shows the title; kept here for assistive tech. */}
      <div className="sr-only">
        <h1>Cohorts</h1>
        <p>Companies by the website signals they carry now.</p>
      </div>
      <CohortBuilder />
    </div>
  );
}

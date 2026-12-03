import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { api } from "../api";
import { CardHero } from "../components/card-hero";
import { ordinal } from "../projected-standings-view";
import { personalQueryKey, useViewerIdentity } from "../viewer-scope";

/** The league's draft grade for the signed-in team; both the summary card and the recap table read it. */
export function useDraftGrade(leagueId: string, selection?: { kind: "rookie" | "startup"; season?: string }) {
  // The grade depends on who is signed in, so it is keyed (and cleared on sign-out) like the other personal queries.
  const viewer = useViewerIdentity();
  return useQuery({
    queryKey: personalQueryKey(viewer, "draft-grade", leagueId, selection?.kind ?? "default", selection?.season ?? ""),
    queryFn: () => api.getDraftGrade({ leagueId, kind: selection?.kind, season: selection?.season }),
    staleTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    // The endpoint answers 409 while the viewer's dashboard cache is still
    // warming, and this query used to take that first failure as final:
    // the recap then showed ungraded dashes for the whole view with no
    // explanation. The endpoint is a read, so retry transient failures
    // with backoff long enough for the cache to land.
    retry: 4,
    retryDelay: (attemptIndex: number) => Math.min(2000 * 2 ** attemptIndex, 15_000),
  });
}

/** Raised summary at the top of My team: the draft graded on draft day and again today. Shows nothing until a grade exists. */
export function DraftGradeCard({ leagueId }: { leagueId: string }) {
  const grade = useDraftGrade(leagueId).data?.grade;
  if (!grade) return null;

  const items = [
    { label: "Draft day", result: grade.draftDay },
    { label: "Today", result: grade.today },
  ].flatMap(({ label, result }) => (result ? [{ label, value: result.letter, sub: `${ordinal(result.rank)} of ${result.of}` }] : []));
  if (items.length === 0) return null;

  return (
    <Card className="draft-grade gap-0 py-0 shadow-sm">
      <div className="draft-grade-eyebrow">Draft grade</div>
      <CardHero ariaLabel="Draft grade" items={items} />
    </Card>
  );
}

interface EvalBarProps {
  score: number | null;
  mate: number | null;
  orientation: 'white' | 'black';
}

/** Maps a centipawn score to the white share of the bar (0..1). */
function whiteShare(score: number, mate: number | null): number {
  if (mate !== null) return mate > 0 ? 1 : 0;
  const capped = Math.max(-1000, Math.min(1000, score));
  return 1 / (1 + Math.exp(-capped / 260));
}

export function EvalBar({ score, mate, orientation }: EvalBarProps) {
  const share = score === null ? 0.5 : whiteShare(score, mate);
  const whitePct = (orientation === 'white' ? share : 1 - share) * 100;
  const label =
    score === null
      ? '—'
      : mate !== null
        ? `M${Math.abs(mate)}`
        : `${score > 0 ? '+' : ''}${(score / 100).toFixed(1)}`;

  return (
    <div className="evalbar" title="Evaluation">
      <div className="evalbar-fill black" style={{ height: `${100 - whitePct}%` }} />
      <div className="evalbar-fill white" style={{ height: `${whitePct}%` }} />
      <span className="evalbar-label">{label}</span>
    </div>
  );
}

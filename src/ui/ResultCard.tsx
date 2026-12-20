// Result modal + shareable PNG card (canvas 2D, includes a snapshot of the 3D view).

import type { HudState } from '../game/engine';
import { getScenario } from '../levels/scenarios';
import { VEHICLES } from '../levels/vehicles';

const GRADE_COLORS: Record<string, string> = { S: '#ffcc33', A: '#34c759', B: '#3ea6ff', C: '#ff9f0a', F: '#ff3b30' };

type Result = NonNullable<HudState['result']>;

function metricRows(r: Result): [string, string][] {
  const m = r.metrics;
  const rows: [string, string][] = [];
  if (m.curbCm !== null) {
    rows.push(['Curb distance', `${m.curbCm} cm`]);
    rows.push(['Front / rear gap', `${m.frontGapCm} / ${m.rearGapCm} cm`]);
  } else {
    rows.push(['Lateral centering', `${m.lateralCm} cm`]);
    rows.push(['Longitudinal', `${m.longitudinalCm} cm`]);
  }
  rows.push(['Heading error', `${m.headingDeg.toFixed(1)}°`]);
  rows.push(['Gear shifts', `${r.shifts}`]);
  rows.push(['Time', `${r.time.toFixed(1)} s`]);
  rows.push(['Repair bill', r.bill ? `$${r.bill.toLocaleString('en-US')}` : '$0']);
  return rows;
}

async function renderCard(r: Result, hud: HudState): Promise<string> {
  const W = 1080;
  const H = 1350;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0f1620');
  bg.addColorStop(1, '#1b2735');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  if (r.snapshot) {
    const img = new Image();
    img.src = r.snapshot;
    await img.decode().catch(() => undefined);
    const ih = 560;
    const scale = Math.max(W / img.width, ih / img.height);
    const sw = W / scale;
    const sh = ih / scale;
    g.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, W, ih);
    const fade = g.createLinearGradient(0, ih - 200, 0, ih);
    fade.addColorStop(0, 'rgba(15,22,32,0)');
    fade.addColorStop(1, 'rgba(15,22,32,1)');
    g.fillStyle = fade;
    g.fillRect(0, ih - 200, W, 200);
  }
  const def = getScenario(hud.scenarioId);
  g.fillStyle = '#8fa3b8';
  g.font = '600 30px system-ui, sans-serif';
  g.fillText(`${r.practice ? 'PRACTICE' : 'CHALLENGE'} · LEVEL ${def.index}`, 64, 610);
  g.fillStyle = '#ffffff';
  g.font = '800 56px system-ui, sans-serif';
  g.fillText(def.name, 64, 676);
  g.fillStyle = '#8fa3b8';
  g.font = '500 30px system-ui, sans-serif';
  g.fillText(`${VEHICLES[hud.vehicleId].name} (${VEHICLES[hud.vehicleId].classLabel})`, 64, 722);
  // Grade medallion.
  const gc = GRADE_COLORS[r.grade];
  g.beginPath();
  g.arc(W - 170, 660, 110, 0, Math.PI * 2);
  g.fillStyle = gc;
  g.fill();
  g.fillStyle = '#0f1620';
  g.font = '900 150px system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillText(r.grade, W - 170, 712);
  g.font = '700 30px system-ui, sans-serif';
  g.fillStyle = '#ffffff';
  g.fillText(`${r.score} / 100`, W - 170, 806);
  g.textAlign = 'left';
  let y = 850;
  g.font = '500 36px system-ui, sans-serif';
  for (const [k, v] of metricRows(r)) {
    g.fillStyle = '#8fa3b8';
    g.fillText(k, 64, y);
    g.fillStyle = '#ffffff';
    g.textAlign = 'right';
    g.fillText(v, W - 64, y);
    g.textAlign = 'left';
    y += 56;
  }
  g.fillStyle = '#c9d6e3';
  g.font = 'italic 30px system-ui, sans-serif';
  g.fillText(r.notes[0] ?? '', 64, y + 20);
  g.fillStyle = '#5d7389';
  g.font = '600 26px system-ui, sans-serif';
  g.fillText('PARKSIM 3D — metric Ackermann parking simulator', 64, H - 50);
  return c.toDataURL('image/png');
}

export function ResultCard({
  hud,
  onReplay,
  onRetry,
  onNext,
  onClose,
}: {
  hud: HudState;
  onReplay: (() => void) | null;
  onRetry: () => void;
  onNext: (() => void) | null;
  onClose: () => void;
}) {
  const r = hud.result!;
  const download = async () => {
    const url = await renderCard(r, hud);
    const a = document.createElement('a');
    a.href = url;
    a.download = `parksim-${hud.scenarioId}-${r.grade}.png`;
    a.click();
  };
  return (
    <div className="modal-backdrop">
      <div className="result glass" role="dialog" aria-label="Result">
        <div className="result-head">
          <div>
            <div className="eyebrow">{r.practice ? 'Practice result' : 'Challenge result'}</div>
            <h2>{getScenario(hud.scenarioId).name}</h2>
          </div>
          <div className="grade" style={{ background: GRADE_COLORS[r.grade] }}>
            {r.grade}
          </div>
        </div>
        <div className="score-line">
          Score <b>{r.score}</b>/100
        </div>
        <table className="metrics">
          <tbody>
            {metricRows(r).map(([k, v]) => (
              <tr key={k}>
                <td>{k}</td>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {hud.repairs.length > 0 && (
          <div className="bill-list">
            {hud.repairs.map((x, i) => (
              <div key={i}>
                <span>{x.label}</span>
                <span>${x.cost.toLocaleString('en-US')}</span>
              </div>
            ))}
          </div>
        )}
        <ul className="notes">
          {r.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        <div className="result-actions">
          <button className="btn primary" onClick={onRetry}>
            Retry
          </button>
          <button className="btn" onClick={onReplay ?? undefined} disabled={!onReplay} title={onReplay ? 'Watch this attempt again' : 'Attempt too short to replay'}>
            ▶ Watch Replay
          </button>
          {onNext && (
            <button className="btn" onClick={onNext}>
              Next level →
            </button>
          )}
          <button className="btn" onClick={download}>
            Download PNG
          </button>
          <button className="btn ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

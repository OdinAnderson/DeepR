import { useState } from 'react';
import { Crown, ChevronDown, ChevronUp, CheckCircle, XCircle, Loader2 } from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';

function PointList({ title, icon, points, bullet }) {
  if (!points?.length) return null;
  return (
    <div className="bg-deepr-bg rounded-lg p-4">
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <span className="text-sm font-medium text-deepr-text">{title}</span>
      </div>
      <ul className="space-y-1">
        {points.map((point, i) => (
          <li key={i} className="text-sm text-deepr-text-muted flex items-start gap-2">
            <span className={`${bullet} mt-1`}>•</span>
            {point}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ChairmanCard({ chairman, isLoading, modelName }) {
  const [isExpanded, setIsExpanded] = useState(true);

  if (isLoading) {
    return (
      <div className="card border-2 border-deepr-accent/50 bg-gradient-to-br from-deepr-card to-deepr-accent/5">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-12 h-12 bg-deepr-accent/20 rounded-full flex items-center justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-deepr-accent" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-deepr-text">Chairman's Synthesis</h2>
            <p className="text-sm text-deepr-text-muted">{modelName ? `${modelName} is synthesizing...` : 'Synthesizing...'}</p>
          </div>
        </div>
        <div className="space-y-3 animate-pulse">
          <div className="h-4 bg-deepr-border rounded w-full" />
          <div className="h-4 bg-deepr-border rounded w-5/6" />
          <div className="h-4 bg-deepr-border rounded w-4/6" />
        </div>
      </div>
    );
  }

  if (!chairman) return null;
  const hasPoints = chairman.agreements?.length || chairman.disagreements?.length;

  return (
    <div className="card border-2 border-deepr-accent/50 bg-gradient-to-br from-deepr-card to-deepr-accent/5 animate-slide-up glow-accent">
      <div className="flex items-start justify-between mb-6 gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 bg-gradient-to-br from-deepr-accent to-deepr-info rounded-full flex items-center justify-center">
            <Crown className="w-6 h-6 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-xl font-bold text-deepr-text">Chairman's Synthesis</h2>
              <span className="badge badge-accent text-xs">Final Decision</span>
            </div>
            <p className="text-sm text-deepr-text-muted">Model: {chairman.modelName}</p>
          </div>
        </div>
        {chairman.consensusScore != null && (
          <div className="text-right">
            <div className="text-2xl font-bold text-deepr-success">{chairman.consensusScore}%</div>
            <div className="text-sm text-deepr-text-muted">Consensus Score</div>
          </div>
        )}
      </div>

      {hasPoints ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
          <PointList
            title="Agreements"
            icon={<CheckCircle className="w-4 h-4 text-deepr-success" />}
            points={chairman.agreements}
            bullet="text-deepr-success"
          />
          <PointList
            title="Disagreements"
            icon={<XCircle className="w-4 h-4 text-deepr-warning" />}
            points={chairman.disagreements}
            bullet="text-deepr-warning"
          />
        </div>
      ) : null}

      <div className="border-t border-deepr-border pt-4">
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="flex items-center gap-2 text-sm text-deepr-accent hover:text-deepr-accent-hover transition-colors mb-4"
        >
          {isExpanded ? (
            <>
              <ChevronUp className="w-4 h-4" />
              Hide full synthesis
            </>
          ) : (
            <>
              <ChevronDown className="w-4 h-4" />
              Show full synthesis
            </>
          )}
        </button>
        {isExpanded && (
          <div className="animate-fade-in">
            <MarkdownRenderer content={chairman.finalDecision} />
          </div>
        )}
      </div>
    </div>
  );
}

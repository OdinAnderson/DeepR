import { useState } from 'react';
import { Sparkles, ChevronDown, ChevronUp, Loader2 } from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';

export function FinalDecisionCard({ decision, isLoading, loadingLabel }) {
  const [isExpanded, setIsExpanded] = useState(true);

  if (isLoading) {
    return (
      <div className="card border-2 border-deepr-warning/50 bg-gradient-to-br from-deepr-card to-deepr-warning/5">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 bg-deepr-warning/20 rounded-full flex items-center justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-deepr-warning" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-deepr-text">Final Decision</h2>
            <p className="text-sm text-deepr-text-muted">{loadingLabel ? `${loadingLabel} is deciding...` : 'Deciding...'}</p>
          </div>
        </div>
      </div>
    );
  }

  if (!decision) return null;

  return (
    <div className="card border-2 border-deepr-warning/50 bg-gradient-to-br from-deepr-card to-deepr-warning/5 animate-slide-up glow-success">
      <div className="flex items-start justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 bg-gradient-to-br from-deepr-warning to-deepr-success rounded-full flex items-center justify-center">
            <Sparkles className="w-6 h-6 text-white" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-deepr-text">{decision.title || 'Final Decision'}</h2>
            <p className="text-sm text-deepr-text-muted">
              {decision.role} · Model: {decision.modelName}
            </p>
          </div>
        </div>
      </div>

      <div className="border-t border-deepr-border pt-4">
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="flex items-center gap-2 text-sm text-deepr-accent hover:text-deepr-accent-hover transition-colors mb-4"
        >
          {isExpanded ? (
            <>
              <ChevronUp className="w-4 h-4" />
              Hide full decision
            </>
          ) : (
            <>
              <ChevronDown className="w-4 h-4" />
              Show full decision
            </>
          )}
        </button>
        {isExpanded && (
          <div className="animate-fade-in">
            <MarkdownRenderer content={decision.content} />
          </div>
        )}
      </div>
    </div>
  );
}

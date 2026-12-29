import { useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, AlertTriangle } from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';

export function RoleCard({ role, stepNumber, isLoading, loadingLabel, delay = 0 }) {
  const [isExpanded, setIsExpanded] = useState(true);

  if (isLoading) {
    return (
      <div className="card border-l-4" style={{ borderLeftColor: '#8b5cf6', animationDelay: `${delay}ms` }}>
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 rounded-full bg-deepr-border flex items-center justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-deepr-accent" />
          </div>
          <div className="text-deepr-text-muted">
            Step {stepNumber}{loadingLabel ? `: ${loadingLabel} is working...` : ' is working...'}
          </div>
        </div>
      </div>
    );
  }

  if (!role) return null;

  return (
    <div className="relative animate-slide-up" style={{ animationDelay: `${delay}ms` }}>
      <div className="card card-hover border-l-4" style={{ borderLeftColor: role.error ? '#EF4444' : role.color }}>
        <div className="flex items-start gap-4">
          <div className="flex flex-col items-center">
            <div
              className="w-10 h-10 rounded-full flex items-center justify-center text-xl"
              style={{ backgroundColor: `${role.color}20` }}
            >
              {role.icon}
            </div>
            <div
              className="mt-2 w-6 h-6 rounded-full border-2 flex items-center justify-center text-xs font-bold"
              style={{ borderColor: role.color, color: role.color }}
            >
              {stepNumber}
            </div>
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex items-center flex-wrap gap-2 mb-2">
              <h3 className="font-semibold text-deepr-text">{role.role}</h3>
              <span className="badge" style={{ backgroundColor: `${role.color}20`, color: role.color }}>
                {role.focus}
              </span>
              <span className="text-xs text-deepr-text-muted">Model: {role.modelName}</span>
            </div>

            {role.error ? (
              <p className="text-sm text-deepr-error flex items-start gap-2" data-testid="role-error">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                {role.modelName} {role.error}. The team continued without this step.
              </p>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setIsExpanded(!isExpanded)}
                  className="flex items-center gap-1 text-sm text-deepr-accent hover:text-deepr-accent-hover transition-colors mb-2"
                >
                  {isExpanded ? (
                    <>
                      <ChevronUp className="w-4 h-4" />
                      Collapse
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-4 h-4" />
                      Expand
                    </>
                  )}
                </button>
                {isExpanded && (
                  <div className="animate-fade-in">
                    <MarkdownRenderer content={role.content} />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

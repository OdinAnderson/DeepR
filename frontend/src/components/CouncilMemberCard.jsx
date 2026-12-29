import { useState } from 'react';
import { ChevronDown, ChevronUp, CheckCircle, AlertTriangle, Loader2 } from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';

function Avatar({ member }) {
  return (
    <div
      className="w-10 h-10 rounded-full flex items-center justify-center text-white font-bold"
      style={{ backgroundColor: member.color || '#6B7280' }}
    >
      {(member.name || '?').charAt(0)}
    </div>
  );
}

export function CouncilMemberCard({ member, isLoading, delay = 0 }) {
  const [isExpanded, setIsExpanded] = useState(false);
  if (!member) return null;

  if (isLoading) {
    return (
      <div className="card border-l-4" style={{ borderLeftColor: member.color || '#8b5cf6', animationDelay: `${delay}ms` }}>
        <div className="flex items-center gap-3">
          <Avatar member={member} />
          <div>
            <h3 className="font-semibold text-deepr-text">{member.name}</h3>
            <p className="text-sm text-deepr-text-muted flex items-center gap-1">
              <Loader2 className="w-3 h-3 animate-spin" /> Thinking...
            </p>
          </div>
        </div>
        <div className="mt-4 space-y-2 animate-pulse">
          <div className="h-3 bg-deepr-border rounded w-full" />
          <div className="h-3 bg-deepr-border rounded w-5/6" />
          <div className="h-3 bg-deepr-border rounded w-4/6" />
        </div>
      </div>
    );
  }

  if (member.error) {
    return (
      <div className="card border-l-4 border-deepr-error/60" style={{ borderLeftColor: '#EF4444' }}>
        <div className="flex items-center gap-3 mb-3">
          <Avatar member={member} />
          <div>
            <h3 className="font-semibold text-deepr-text">{member.name}</h3>
            <p className="text-sm text-deepr-text-muted">{member.provider}</p>
          </div>
        </div>
        <p className="text-sm text-deepr-error flex items-start gap-2" data-testid="member-error">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          {member.name} {member.error}.
        </p>
      </div>
    );
  }

  const c = member.confidence;
  const confidenceColor = c == null ? 'text-deepr-text-muted' : c >= 85 ? 'text-deepr-success' : c >= 70 ? 'text-deepr-warning' : 'text-deepr-error';

  return (
    <div className="card card-hover border-l-4 animate-slide-up" style={{ borderLeftColor: member.color, animationDelay: `${delay}ms` }}>
      <div className="flex items-start justify-between mb-4">
        <div className="flex items-center gap-3">
          <Avatar member={member} />
          <div>
            <h3 className="font-semibold text-deepr-text">{member.name}</h3>
            <p className="text-sm text-deepr-text-muted">{member.provider}</p>
          </div>
        </div>
        {c != null && (
          <div className="flex items-center gap-2" title="Self-reported confidence">
            <CheckCircle className={`w-4 h-4 ${confidenceColor}`} />
            <span className={`font-semibold ${confidenceColor}`}>{c}%</span>
          </div>
        )}
      </div>

      <div className="mb-4">
        <MarkdownRenderer content={member.summary} />
      </div>

      {member.reasoning && member.reasoning !== member.summary && (
        <div className="border-t border-deepr-border pt-4">
          <button
            type="button"
            onClick={() => setIsExpanded(!isExpanded)}
            className="flex items-center gap-2 text-sm text-deepr-accent hover:text-deepr-accent-hover transition-colors"
          >
            {isExpanded ? (
              <>
                <ChevronUp className="w-4 h-4" />
                Hide detailed reasoning
              </>
            ) : (
              <>
                <ChevronDown className="w-4 h-4" />
                Show detailed reasoning
              </>
            )}
          </button>

          {isExpanded && (
            <div className="mt-4 p-4 bg-deepr-bg rounded-lg animate-fade-in">
              <MarkdownRenderer content={member.reasoning} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

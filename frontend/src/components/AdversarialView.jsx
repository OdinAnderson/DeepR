import { useState, useEffect, useRef } from 'react';
import { Swords, ArrowDown, Loader2, AlertTriangle } from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';
import { SaveShareButtons } from './SaveShareButtons';
import { DEFAULT_MAX_PROMPT_CHARS } from './QuestionInput';
import { loadConfig, streamRun } from '../api';

const ROLE_META = {
  advocate: { name: 'Advocate', icon: '⚔️', color: '#10B981', focus: 'Takes a firm position' },
  challenger: { name: 'Challenger', icon: '🛡️', color: '#EF4444', focus: 'Attacks the reasoning' },
  arbiter: { name: 'Arbiter', icon: '⚖️', color: '#F59E0B', focus: 'Weighs both and synthesizes' },
};
const ROLE_KEYS = ['advocate', 'challenger', 'arbiter'];

function turnLimitOptions(maxCycles) {
  const opts = [{ value: 'smart', label: 'Smart', description: `The Arbiter decides when the conclusion is settled (max ${maxCycles} rounds)` }];
  for (let n = 1; n <= maxCycles; n++) {
    opts.push({ value: String(n), label: `${n} Round${n === 1 ? '' : 's'}`, description: `Exactly ${n} debate round${n === 1 ? '' : 's'}` });
  }
  return opts;
}

function DebateRoleSelector({ config, roles, onRolesChange, disabled }) {
  return (
    <div className="card">
      <div className="mb-4">
        <h3 className="text-lg font-semibold text-deepr-text">Debate Roles</h3>
        <p className="text-sm text-deepr-text-muted">Choose the model for each role.</p>
      </div>
      <div className="space-y-3">
        {ROLE_KEYS.map((key) => (
          <div
            key={key}
            className="p-4 bg-deepr-bg rounded-lg border border-deepr-border flex flex-col md:flex-row md:items-center gap-3"
            style={{ borderLeftColor: ROLE_META[key].color, borderLeftWidth: '4px' }}
          >
            <div className="flex items-center gap-2 md:w-1/2">
              <span className="text-2xl">{ROLE_META[key].icon}</span>
              <div>
                <div className="font-semibold text-deepr-text">{ROLE_META[key].name}</div>
                <div className="text-sm text-deepr-text-muted">{ROLE_META[key].focus}</div>
              </div>
            </div>
            <select
              value={roles[key]}
              onChange={(e) => onRolesChange({ ...roles, [key]: e.target.value })}
              className="input-field md:w-1/2"
              aria-label={`${ROLE_META[key].name} model`}
              disabled={disabled}
            >
              {config.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name} ({model.provider})
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
    </div>
  );
}

function CycleCard({ cycle, cycleNumber, isExpanded, onToggle, hideArbiter, roleNames }) {
  const keys = hideArbiter ? ['advocate', 'challenger'] : ROLE_KEYS;
  return (
    <div className="card">
      <button type="button" onClick={onToggle} className="w-full flex items-center justify-between text-left">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 bg-deepr-accent/20 rounded-full flex items-center justify-center">
            <span className="font-bold text-deepr-accent">{cycleNumber}</span>
          </div>
          <span className="font-semibold text-deepr-text">Debate Round {cycleNumber}</span>
          {cycle.converged && (
            <span className="px-2 py-1 bg-deepr-success/20 text-deepr-success text-xs rounded-full">Converged</span>
          )}
        </div>
        <ArrowDown className={`w-5 h-5 text-deepr-text-muted transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
      </button>

      {isExpanded && (
        <div className="mt-4 space-y-4">
          {keys.map((key) => (
            <div key={key} className="p-4 bg-deepr-bg rounded-lg border-l-4" style={{ borderLeftColor: ROLE_META[key].color }}>
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <span className="text-xl">{ROLE_META[key].icon}</span>
                <span className="font-semibold text-deepr-text">{ROLE_META[key].name}</span>
                <span className="text-xs text-deepr-text-muted">{roleNames?.[key]}</span>
              </div>
              <div className="prose-custom">
                <MarkdownRenderer content={cycle[`${key}_output`]} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LoadingCycle({ currentRole, roleNames }) {
  return (
    <div className="card">
      <div className="flex items-center gap-3 mb-4">
        <Loader2 className="w-5 h-5 text-deepr-accent animate-spin" />
        <span className="font-semibold text-deepr-text">
          Debate in progress{currentRole && roleNames?.[currentRole] ? `: ${roleNames[currentRole]} is the ${ROLE_META[currentRole].name}` : '...'}
        </span>
      </div>
      <div className="flex items-center gap-4 flex-wrap">
        {ROLE_KEYS.map((role, index) => {
          const isActive = role === currentRole;
          const isComplete = ROLE_KEYS.indexOf(currentRole) > index;
          return (
            <div key={role} className="flex items-center gap-2">
              <div
                className={`w-8 h-8 rounded-full flex items-center justify-center ${
                  isComplete
                    ? 'bg-deepr-success text-white'
                    : isActive
                      ? 'bg-deepr-accent text-white animate-pulse'
                      : 'bg-deepr-border text-deepr-text-muted'
                }`}
              >
                {isComplete ? '✓' : ROLE_META[role].icon}
              </div>
              <span className={`text-sm ${isActive ? 'text-deepr-accent' : 'text-deepr-text-muted'}`}>{ROLE_META[role].name}</span>
              {index < 2 && <ArrowDown className="w-4 h-4 text-deepr-border rotate-[-90deg] mx-2" />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AdversarialView() {
  const [config, setConfig] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [question, setQuestion] = useState('');
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [results, setResults] = useState(null);
  const [roleErrors, setRoleErrors] = useState([]);
  const [error, setError] = useState(null);
  const [roles, setRoles] = useState(null);
  const [roleNames, setRoleNames] = useState(null);
  const [turnLimit, setTurnLimit] = useState('smart');
  const [expandedCycles, setExpandedCycles] = useState({});
  const [currentRole, setCurrentRole] = useState(null);
  const [currentCycle, setCurrentCycle] = useState(0);
  const [maxCyclesRun, setMaxCyclesRun] = useState(null);
  const abortRef = useRef(null);

  useEffect(() => {
    let alive = true;
    loadConfig()
      .then((cfg) => {
        if (!alive) return;
        setConfig(cfg);
        setRoles({ advocate: cfg.defaults.debate.advocate, challenger: cfg.defaults.debate.challenger, arbiter: cfg.defaults.debate.arbiter });
      })
      .catch((err) => alive && setLoadError(err.message));
    return () => {
      alive = false;
      abortRef.current?.abort();
    };
  }, []);

  const maxChars = config?.limits?.maxPromptChars ?? DEFAULT_MAX_PROMPT_CHARS;
  const maxCycles = config?.limits?.maxDebateCycles ?? 3;
  const options = turnLimitOptions(maxCycles);
  const tooLong = inputValue.trim().length > maxChars;

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!inputValue.trim() || tooLong || isLoading) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setQuestion(inputValue.trim());
    setIsLoading(true);
    setError(null);
    setResults(null);
    setRoleErrors([]);
    setExpandedCycles({});
    setCurrentCycle(1);
    setCurrentRole('advocate');
    let cycles = [];

    try {
      await streamRun(
        'api/debate/stream',
        {
          question: inputValue.trim(),
          roles: roles ?? undefined,
          turnLimit: turnLimit === 'smart' ? 'smart' : Number(turnLimit),
        },
        (data) => {
          if (data.type === 'start') {
            setRoleNames(Object.fromEntries(ROLE_KEYS.map((k) => [k, data.roles[k].modelName])));
            setMaxCyclesRun(data.maxCycles);
          } else if (data.type === 'cycle_start') {
            setCurrentCycle(data.cycle);
            setCurrentRole('advocate');
          } else if (data.type === 'role_start') {
            setCurrentRole(data.role);
          } else if (data.type === 'role_error') {
            setRoleErrors((prev) => [...prev, `Round ${data.cycle}: ${data.message}.`]);
          } else if (data.type === 'cycle_complete') {
            cycles = [...cycles, data.data];
            setResults({ cycles, final_output: null, summary: null });
            setExpandedCycles((prev) => ({ ...prev, [data.cycle]: true }));
          } else if (data.type === 'complete') {
            setResults({
              cycles: data.cycles,
              final_output: data.final_output,
              summary: data.summary,
              stop_reason: data.stop_reason,
            });
          }
        },
        { signal: controller.signal },
      );
    } catch (err) {
      if (err?.name !== 'AbortError') setError(err.message);
    } finally {
      if (abortRef.current === controller) {
        setIsLoading(false);
        setCurrentRole(null);
      }
    }
  };

  const handleReset = () => {
    abortRef.current?.abort();
    setQuestion('');
    setInputValue('');
    setResults(null);
    setRoleErrors([]);
    setError(null);
    setExpandedCycles({});
    setCurrentCycle(0);
    setCurrentRole(null);
  };

  const toggleCycle = (n) => setExpandedCycles((prev) => ({ ...prev, [n]: !prev[n] }));
  const started = isLoading || results || error;

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="text-center space-y-4">
          <h1 className="text-4xl md:text-5xl font-bold text-gradient">Adversarial Debate</h1>
          <p className="text-lg text-deepr-text-muted max-w-2xl mx-auto">
            An Advocate argues, a Challenger attacks the argument, and an Arbiter judges, over one or more rounds, to reach a
            refined conclusion.
          </p>
        </div>

        {!started && (
          <section className="card p-4 sm:p-5 bg-gradient-to-br from-deepr-card to-deepr-accent/5 border-deepr-accent/30">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 bg-deepr-accent/20 rounded-full flex items-center justify-center flex-shrink-0">
                <Swords className="w-5 h-5 text-deepr-accent" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-deepr-text mb-1">How Adversarial Debate Works</h2>
                <div className="text-sm text-deepr-text-muted space-y-1">
                  <p>Three roles debate in rounds:</p>
                  <ol className="list-decimal list-inside space-y-0.5">
                    <li><strong className="text-deepr-text">Advocate</strong> takes a strong position and argues for it</li>
                    <li><strong className="text-deepr-text">Challenger</strong> attacks the argument, finding flaws and weaknesses</li>
                    <li><strong className="text-deepr-text">Arbiter</strong> evaluates both sides and synthesizes the best conclusion</li>
                  </ol>
                  <p>In Smart mode the Arbiter decides whether another round would help, up to {maxCycles} rounds.</p>
                </div>
              </div>
            </div>
          </section>
        )}
      </div>

      <div className="card">
        <div className="flex items-center gap-2 mb-4">
          <Swords className="w-5 h-5 text-deepr-accent" />
          <h3 className="text-lg font-semibold text-deepr-text">Debate Topic</h3>
        </div>

        <form onSubmit={handleSubmit}>
          <textarea
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder="Enter a topic or question for adversarial debate..."
            className="textarea-field h-32"
            maxLength={maxChars}
            aria-label="Debate topic"
            disabled={isLoading}
          />
          <div className={`mt-1 mb-3 text-xs text-right ${tooLong ? 'text-deepr-error' : 'text-deepr-text-muted'}`}>
            {inputValue.length} / {maxChars}
          </div>

          <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-end justify-between">
            <div className="w-full sm:w-auto">
              <label className="block text-sm text-deepr-text-muted mb-2" htmlFor="debate-turn-limit">
                Turn Limit
              </label>
              <select
                id="debate-turn-limit"
                value={turnLimit}
                onChange={(e) => setTurnLimit(e.target.value)}
                className="input-field w-full sm:w-48"
                disabled={isLoading}
              >
                {options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-deepr-text-muted mt-1">{options.find((o) => o.value === turnLimit)?.description}</p>
            </div>

            <div className="flex gap-2 w-full sm:w-auto">
              {started && !isLoading && (
                <button type="button" onClick={handleReset} className="btn-secondary flex-1 sm:flex-none">
                  New Debate
                </button>
              )}
              <button
                type="submit"
                disabled={!inputValue.trim() || tooLong || isLoading}
                className="btn-primary flex-1 sm:flex-none flex items-center justify-center gap-2"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Debating...
                  </>
                ) : (
                  <>
                    <Swords className="w-4 h-4" />
                    Start Debate
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>

      {loadError && (
        <div className="card border-deepr-error/50 bg-deepr-error/10">
          <p className="text-deepr-error">Could not load the model list: {loadError}</p>
        </div>
      )}

      {!started && config && roles && <DebateRoleSelector config={config} roles={roles} onRolesChange={setRoles} disabled={isLoading} />}

      {roleErrors.length > 0 && (
        <div className="card border-deepr-warning/50 bg-deepr-warning/10">
          {roleErrors.map((msg, i) => (
            <p key={i} className="text-sm text-deepr-warning flex items-start gap-2" data-testid="role-error">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              {msg}
            </p>
          ))}
        </div>
      )}

      {error && (
        <div className="card border-deepr-error/50 bg-deepr-error/10" role="alert">
          <p className="text-deepr-error">{error}</p>
        </div>
      )}

      {isLoading && (
        <div className="space-y-4">
          <div className="text-center text-deepr-text-muted">
            Round {currentCycle} of {turnLimit === 'smart' ? `${maxCyclesRun ?? maxCycles} max` : turnLimit}
          </div>
          <LoadingCycle currentRole={currentRole} roleNames={roleNames} />
        </div>
      )}

      {results && (
        <div className="space-y-6">
          {results.summary && (
            <div className="card bg-deepr-accent/10 border-deepr-accent/30">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-xl">📊</span>
                <span className="font-semibold text-deepr-text">Debate Summary</span>
              </div>
              <p className="text-deepr-text-muted">
                {results.summary}
                {results.stop_reason && <span className="block mt-2 text-sm italic">{results.stop_reason}</span>}
              </p>
            </div>
          )}

          {results.cycles?.map((cycle, index) => (
            <CycleCard
              key={index}
              cycle={cycle}
              cycleNumber={index + 1}
              isExpanded={expandedCycles[index + 1]}
              onToggle={() => toggleCycle(index + 1)}
              hideArbiter={index === results.cycles.length - 1 && !!results.final_output}
              roleNames={roleNames}
            />
          ))}

          {results.final_output && (
            <div className="card bg-gradient-to-br from-deepr-card to-deepr-warning/10 border-deepr-warning/30">
              <div className="flex items-center justify-between mb-4 gap-4 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="text-2xl">⚖️</span>
                  <span className="text-xl font-bold text-deepr-text">Final Verdict</span>
                  {roleNames?.arbiter && <span className="text-sm text-deepr-text-muted">by {roleNames.arbiter}</span>}
                </div>
                <div className="flex items-center gap-4">
                  <span className="text-sm text-deepr-success" data-testid="run-complete">Debate complete</span>
                  <SaveShareButtons prompt={question} mode="adversarial" config={{ roles: roleNames, turnLimit }} results={results} />
                </div>
              </div>
              <div className="prose-custom">
                <MarkdownRenderer content={results.final_output} />
              </div>
            </div>
          )}
        </div>
      )}

    </div>
  );
}

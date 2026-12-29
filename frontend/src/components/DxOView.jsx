import { useState, useEffect, useRef } from 'react';
import { GitBranch, ArrowDown } from 'lucide-react';
import { QuestionInput } from './QuestionInput';
import { RoleCard } from './RoleCard';
import { FinalDecisionCard } from './FinalDecisionCard';
import { DxORoleSelector } from './DxORoleSelector';
import { SaveShareButtons } from './SaveShareButtons';
import { loadConfig, streamRun } from '../api';

const PHASES = ['leadResearcher', 'criticalReviewer', 'domainExpert', 'dataAnalyst', 'finalDecision'];
const PHASE_LABELS = ['Lead', 'Reviewer', 'Expert', 'Analyst', 'Final'];

export function DxOView() {
  const [question, setQuestion] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [results, setResults] = useState(null);
  const [stages, setStages] = useState(null); // from the start event: model names per stage
  const [loadingPhase, setLoadingPhase] = useState(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState(null);
  const [roles, setRoles] = useState(null);
  const [maxChars, setMaxChars] = useState(undefined);
  const abortRef = useRef(null);

  useEffect(() => {
    loadConfig().then((cfg) => setMaxChars(cfg.limits.maxPromptChars)).catch(() => {});
    return () => abortRef.current?.abort();
  }, []);

  const handleSubmit = async (questionText) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setQuestion(questionText);
    setIsLoading(true);
    setError(null);
    setResults({});
    setStages(null);
    setDone(false);
    setLoadingPhase(PHASES[0]);

    try {
      await streamRun(
        'api/dxo/stream',
        { question: questionText, roles: roles ?? undefined },
        (event) => {
          if (event.type === 'start') setStages(event.stages);
          else if (event.type === 'progress') setLoadingPhase(event.stage);
          else if (event.type === 'role' || event.type === 'role_error') {
            setResults((prev) => ({ ...prev, [event.key]: event.data }));
          } else if (event.type === 'complete') {
            setResults(event.results);
            setDone(true);
          }
        },
        { signal: controller.signal },
      );
    } catch (err) {
      if (err?.name !== 'AbortError') setError(err.message);
    } finally {
      if (abortRef.current === controller) {
        setIsLoading(false);
        setLoadingPhase(null);
      }
    }
  };

  const handleReset = () => {
    abortRef.current?.abort();
    setQuestion('');
    setResults(null);
    setStages(null);
    setDone(false);
    setError(null);
    setLoadingPhase(null);
  };

  const getPhaseStatus = (phase) => {
    if (results?.[phase]?.error) return 'error';
    if (results?.[phase]) return 'complete';
    if (isLoading && loadingPhase === phase) return 'loading';
    return 'pending';
  };
  const stageModel = (key) => stages?.find((s) => s.key === key)?.modelName;
  const started = isLoading || (results && Object.keys(results).length > 0);

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="text-center space-y-4">
          <h1 className="text-4xl md:text-5xl font-bold text-gradient">Decision Orchestrator</h1>
          <p className="text-lg text-deepr-text-muted max-w-2xl mx-auto">
            Inspired by Microsoft's MAI-DxO research. Different AI models take specialized roles in turn, and a final model
            makes the call.
          </p>
        </div>

        {!started && (
          <section className="card p-4 sm:p-5 bg-gradient-to-br from-deepr-card to-deepr-accent/5 border-deepr-accent/30">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 bg-deepr-accent/20 rounded-full flex items-center justify-center flex-shrink-0">
                <GitBranch className="w-5 h-5 text-deepr-accent" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-deepr-text mb-1">How DxO Works</h2>
                <div className="text-sm text-deepr-text-muted space-y-1">
                  <p>The Decision Orchestrator (DxO) assigns specialized roles to different AI models:</p>
                  <ol className="list-decimal list-inside space-y-0.5">
                    <li><strong className="text-deepr-text">Lead Researcher</strong> provides initial analysis and recommendations</li>
                    <li><strong className="text-deepr-text">Critical Reviewer</strong> identifies gaps, weaknesses, and alternatives</li>
                    <li><strong className="text-deepr-text">Domain Expert</strong> adds specialized knowledge and best practices</li>
                    <li><strong className="text-deepr-text">Data Analyst</strong> provides quantitative analysis</li>
                    <li><strong className="text-deepr-text">Final Decision</strong> synthesizes all inputs into a revised recommendation</li>
                  </ol>
                </div>
              </div>
            </div>
          </section>
        )}
      </div>

      <QuestionInput onSubmit={handleSubmit} isLoading={isLoading} onReset={handleReset} hasResults={!!started} maxChars={maxChars} />

      {!started && <DxORoleSelector roles={roles} onRolesChange={setRoles} />}

      {error && (
        <div className="card border-deepr-error/50 bg-deepr-error/10" role="alert">
          <p className="text-deepr-error">{error}</p>
        </div>
      )}

      {started && (
        <div className="space-y-6">
          <div className="flex items-center justify-center gap-2 flex-wrap">
            {PHASE_LABELS.map((label, index) => {
              const phase = PHASES[index];
              const status = getPhaseStatus(phase);
              return (
                <div key={phase} className="flex items-center gap-2">
                  <div
                    className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold ${
                      status === 'complete'
                        ? 'bg-deepr-success text-white'
                        : status === 'error'
                          ? 'bg-deepr-error text-white'
                          : status === 'loading'
                            ? 'bg-deepr-accent text-white animate-pulse'
                            : 'bg-deepr-border text-deepr-text-muted'
                    }`}
                  >
                    {status === 'complete' ? '✓' : status === 'error' ? '!' : index + 1}
                  </div>
                  <span
                    className={`text-sm ${
                      status === 'complete'
                        ? 'text-deepr-success'
                        : status === 'error'
                          ? 'text-deepr-error'
                          : status === 'loading'
                            ? 'text-deepr-accent'
                            : 'text-deepr-text-muted'
                    }`}
                  >
                    {label}
                  </span>
                  {index < 4 && <ArrowDown className="w-4 h-4 text-deepr-border mx-2 rotate-[-90deg]" />}
                </div>
              );
            })}
          </div>

          <div className="space-y-4">
            {PHASES.slice(0, 4).map((phase, i) =>
              results?.[phase] || getPhaseStatus(phase) === 'loading' ? (
                <RoleCard
                  key={phase}
                  role={results?.[phase]}
                  stepNumber={i + 1}
                  isLoading={getPhaseStatus(phase) === 'loading'}
                  loadingLabel={stageModel(phase)}
                  delay={i * 200}
                />
              ) : null,
            )}

            {(results?.finalDecision || getPhaseStatus('finalDecision') === 'loading') && (
              <div className="mt-8">
                <FinalDecisionCard
                  decision={results?.finalDecision}
                  isLoading={getPhaseStatus('finalDecision') === 'loading'}
                  loadingLabel={stageModel('finalDecision')}
                />
                {done && (
                  <div className="flex justify-end items-center gap-4 mt-4">
                    <span className="text-sm text-deepr-success" data-testid="run-complete">Decision complete</span>
                    <SaveShareButtons prompt={question} mode="dxo" config={{ roles: stages }} results={results} />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  );
}

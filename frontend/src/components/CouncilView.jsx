import { useState, useEffect, useRef } from 'react';
import { Users, ArrowRight } from 'lucide-react';
import { QuestionInput } from './QuestionInput';
import { CouncilMemberCard } from './CouncilMemberCard';
import { ChairmanCard } from './ChairmanCard';
import { CouncilMemberSelector } from './CouncilMemberSelector';
import { SaveShareButtons } from './SaveShareButtons';
import { loadConfig, streamRun } from '../api';

const howItWorks = [
  { step: 1, title: 'Ask Your Question', description: 'Enter your research question or topic for the council to deliberate' },
  { step: 2, title: 'Council Deliberates', description: 'Several AI models independently analyze it and give their perspectives' },
  { step: 3, title: 'Chairman Synthesizes', description: 'A chairman model combines all inputs into a final, balanced recommendation' },
];

export function CouncilView() {
  const [question, setQuestion] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [members, setMembers] = useState(null); // [{ id, name, ..., pending|error }]
  const [chairman, setChairman] = useState(null);
  const [chairmanName, setChairmanName] = useState('');
  const [stage, setStage] = useState(null); // 'members' | 'chairman' | null
  const [done, setDone] = useState(false);
  const [error, setError] = useState(null);
  const [selectedMembers, setSelectedMembers] = useState([]);
  const [chairmanModel, setChairmanModel] = useState('');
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
    setMembers(null);
    setChairman(null);
    setDone(false);
    setStage('members');

    try {
      await streamRun(
        'api/council/stream',
        {
          question: questionText,
          // Before the model list has loaded, nothing is chosen yet: let the server use its defaults.
          members: chairmanModel ? selectedMembers : undefined,
          chairman: chairmanModel || undefined,
        },
        (event) => {
          if (event.type === 'start') {
            setMembers(event.members.map((m) => ({ id: m.id, name: m.modelName, provider: m.provider, color: m.color, pending: true })));
            setChairmanName(event.chairman.modelName);
          } else if (event.type === 'progress') {
            setStage(event.stage);
          } else if (event.type === 'member' || event.type === 'member_error') {
            setMembers((prev) => {
              const next = [...(prev || [])];
              next[event.index] = event.data;
              return next;
            });
          } else if (event.type === 'chairman') {
            setChairman(event.data);
          } else if (event.type === 'complete') {
            setMembers(event.members);
            setChairman(event.chairman);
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
        setStage(null);
        setMembers((prev) => prev?.map((m) => (m.pending ? { ...m, pending: false, error: 'did not finish' } : m)) ?? prev);
      }
    }
  };

  const handleReset = () => {
    abortRef.current?.abort();
    setQuestion('');
    setMembers(null);
    setChairman(null);
    setDone(false);
    setError(null);
  };

  const started = isLoading || members;
  const membersDone = members && members.every((m) => !m.pending);

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="text-center space-y-4">
          <h1 className="text-4xl md:text-5xl font-bold text-gradient">AI Council</h1>
          <p className="text-lg text-deepr-text-muted max-w-2xl mx-auto">
            Send your prompt to several AI models at once, then let a Chairman model synthesize their answers.
            Inspired by Karpathy's council pattern.
          </p>
        </div>

        {!started && (
          <section className="card p-4 sm:p-5" aria-labelledby="council-how-it-works">
            <h2 id="council-how-it-works" className="text-lg font-semibold text-deepr-text mb-3">How It Works</h2>
            <ol className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {howItWorks.map((item) => (
                <li key={item.step} className="flex items-start gap-3">
                  <span className="w-7 h-7 flex-shrink-0 rounded-full bg-gradient-to-br from-deepr-accent to-deepr-info flex items-center justify-center text-sm font-bold text-white">
                    {item.step}
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold text-deepr-text">{item.title}</h3>
                    <p className="text-sm text-deepr-text-muted">{item.description}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>

      <QuestionInput
        onSubmit={handleSubmit}
        isLoading={isLoading}
        onReset={handleReset}
        hasResults={!!members}
        maxChars={maxChars}
      />

      {!started && (
        <CouncilMemberSelector
          selectedMembers={selectedMembers}
          onSelectionChange={setSelectedMembers}
          chairmanModel={chairmanModel}
          onChairmanChange={setChairmanModel}
        />
      )}

      {error && (
        <div className="card border-deepr-error/50 bg-deepr-error/10" role="alert">
          <p className="text-deepr-error">{error}</p>
        </div>
      )}

      {started && (
        <div className="space-y-8">
          <div className="flex items-center justify-center gap-4 flex-wrap">
            <div
              className={`flex items-center gap-2 px-4 py-2 rounded-lg ${
                membersDone ? 'bg-deepr-success/20 text-deepr-success' : 'bg-deepr-accent/20 text-deepr-accent'
              }`}
            >
              <span className="font-medium">Round 1:</span>
              <span>Individual Answers</span>
              {membersDone && <span className="text-xs">✓</span>}
            </div>
            <ArrowRight className="w-5 h-5 text-deepr-text-muted" />
            <div
              className={`flex items-center gap-2 px-4 py-2 rounded-lg ${
                chairman
                  ? 'bg-deepr-success/20 text-deepr-success'
                  : stage === 'chairman'
                    ? 'bg-deepr-accent/20 text-deepr-accent'
                    : 'bg-deepr-border text-deepr-text-muted'
              }`}
            >
              <span className="font-medium">Round 2:</span>
              <span>Chairman's Synthesis</span>
              {chairman && <span className="text-xs">✓</span>}
            </div>
          </div>

          <div>
            <h2 className="text-xl font-semibold text-deepr-text mb-4 flex items-center gap-2">
              <Users className="w-5 h-5 text-deepr-accent" />
              Council Members
            </h2>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {(members || []).map((member, index) => (
                <CouncilMemberCard key={member.id || index} member={member} isLoading={!!member.pending} delay={index * 200} />
              ))}
            </div>
          </div>

          {(chairman || stage === 'chairman') && (
            <div>
              <ChairmanCard chairman={chairman} isLoading={!chairman && stage === 'chairman'} modelName={chairmanName} />
              {done && (
                <div className="flex justify-end items-center gap-4 mt-4">
                  <span className="text-sm text-deepr-success" data-testid="run-complete">Council complete</span>
                  <SaveShareButtons
                    prompt={question}
                    mode="council"
                    config={{ members: members.map((m) => m.name), chairman: chairmanName }}
                    results={{ members, chairman }}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

    </div>
  );
}

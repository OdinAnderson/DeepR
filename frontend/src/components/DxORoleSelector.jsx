import { useState, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { loadConfig } from '../api';

export const DXO_ROLE_FIELDS = [
  { key: 'lead', label: 'Lead Researcher', focus: 'Primary analysis and recommendation' },
  { key: 'reviewer', label: 'Critical Reviewer', focus: 'Gaps, weaknesses and risks' },
  { key: 'expert', label: 'Domain Expert', focus: 'Industry patterns and constraints' },
  { key: 'analyst', label: 'Data Analyst', focus: 'Quantitative reasoning' },
  { key: 'final', label: 'Final Decision', focus: 'Synthesizes the team into one recommendation' },
];

export function DxORoleSelector({ roles, onRolesChange }) {
  const [config, setConfig] = useState(null);
  const [loadError, setLoadError] = useState(null);

  useEffect(() => {
    let alive = true;
    loadConfig()
      .then((cfg) => {
        if (!alive) return;
        setConfig(cfg);
        if (!roles) onRolesChange({ ...cfg.defaults.dxo });
      })
      .catch((err) => alive && setLoadError(err.message));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loadError) {
    return (
      <div className="card border-deepr-error/50 bg-deepr-error/10">
        <p className="text-deepr-error">Could not load the model list: {loadError}</p>
      </div>
    );
  }
  if (!config || !roles) {
    return (
      <div className="card flex items-center justify-center py-8">
        <Loader2 className="w-6 h-6 text-deepr-accent animate-spin" />
        <span className="ml-2 text-deepr-text-muted">Loading available models...</span>
      </div>
    );
  }

  return (
    <div className="card">
      <div className="mb-4">
        <h3 className="text-lg font-semibold text-deepr-text">Role Assignments</h3>
        <p className="text-sm text-deepr-text-muted">Assign a model to each role. Roles run in order; each sees the earlier ones.</p>
      </div>
      <div className="space-y-3">
        {DXO_ROLE_FIELDS.map((field) => (
          <div key={field.key} className="p-4 bg-deepr-bg rounded-lg border border-deepr-border flex flex-col md:flex-row md:items-center gap-3">
            <div className="md:w-1/2">
              <div className="font-semibold text-deepr-text">{field.label}</div>
              <div className="text-sm text-deepr-text-muted">{field.focus}</div>
            </div>
            <select
              value={roles[field.key]}
              onChange={(e) => onRolesChange({ ...roles, [field.key]: e.target.value })}
              className="input-field md:w-1/2"
              aria-label={`${field.label} model`}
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

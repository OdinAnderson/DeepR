import { useState, useEffect } from 'react';
import { CheckSquare, Loader2 } from 'lucide-react';
import { loadConfig } from '../api';

export function CouncilMemberSelector({ selectedMembers, onSelectionChange, chairmanModel, onChairmanChange }) {
  const [config, setConfig] = useState(null);
  const [loadError, setLoadError] = useState(null);

  useEffect(() => {
    let alive = true;
    loadConfig()
      .then((cfg) => {
        if (!alive) return;
        setConfig(cfg);
        if (selectedMembers.length === 0) onSelectionChange([...cfg.defaults.council.members]);
        if (!chairmanModel) onChairmanChange(cfg.defaults.council.chairman);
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
  if (!config) {
    return (
      <div className="card flex items-center justify-center py-8">
        <Loader2 className="w-6 h-6 text-deepr-accent animate-spin" />
        <span className="ml-2 text-deepr-text-muted">Loading available models...</span>
      </div>
    );
  }

  const { minCouncilMembers: min, maxCouncilMembers: max } = config.limits;
  const toggleMember = (id) => {
    if (selectedMembers.includes(id)) onSelectionChange(selectedMembers.filter((m) => m !== id));
    else if (selectedMembers.length < max) onSelectionChange([...selectedMembers, id]);
  };

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="flex items-center justify-between mb-4 gap-4 flex-wrap">
          <h3 className="text-lg font-semibold text-deepr-text">Council Members</h3>
          <span className={`text-sm ${selectedMembers.length < min ? 'text-deepr-error' : 'text-deepr-text-muted'}`}>
            {selectedMembers.length} selected | pick {min} to {max}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {config.models.map((model) => {
            const isSelected = selectedMembers.includes(model.id);
            const disabled = !isSelected && selectedMembers.length >= max;
            return (
              <button
                key={model.id}
                type="button"
                onClick={() => toggleMember(model.id)}
                disabled={disabled}
                aria-pressed={isSelected}
                className={`relative p-3 rounded-lg border text-left transition-all duration-200 ${
                  isSelected
                    ? 'border-2'
                    : 'border-deepr-border bg-deepr-card hover:bg-deepr-hover'
                } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                style={{
                  borderColor: isSelected ? model.color : undefined,
                  backgroundColor: isSelected ? `${model.color}15` : undefined,
                }}
              >
                <div className="flex items-start gap-2">
                  <div
                    className={`w-5 h-5 rounded flex items-center justify-center flex-shrink-0 mt-0.5 ${isSelected ? '' : 'border border-deepr-border'}`}
                    style={{ backgroundColor: isSelected ? model.color : undefined }}
                  >
                    {isSelected && <CheckSquare className="w-3 h-3 text-white" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-deepr-text text-sm truncate">{model.name}</div>
                    <div className="text-xs text-deepr-text-muted truncate">{model.provider}</div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="card">
        <div className="mb-4">
          <h3 className="text-lg font-semibold text-deepr-text">Chairperson</h3>
          <p className="text-sm text-deepr-text-muted">Synthesizes the final answer from all council members</p>
        </div>
        <select
          value={chairmanModel}
          onChange={(e) => onChairmanChange(e.target.value)}
          className="input-field"
          aria-label="Chairperson model"
        >
          {config.models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name} ({model.provider})
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

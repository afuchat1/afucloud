import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { CopilotModel } from '@/lib/ai-client';

/** The models the Copilot can run on. Auto uses the fast model for quick questions. */
export const COPILOT_MODELS: Array<{ id: CopilotModel; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'engagera-lite', label: 'Fast' },
  { id: 'engagera-pro', label: 'Pro' },
  { id: 'engagera-reason', label: 'Reason' },
  { id: 'engagera-code', label: 'Code' },
];

export function CopilotModelPicker({
  value,
  onChange,
}: {
  value: CopilotModel;
  onChange: (value: CopilotModel) => void;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as CopilotModel)}>
      <SelectTrigger
        className="h-8 w-[104px] shrink-0 text-xs"
        aria-label="Copilot model"
        data-testid="ai-copilot-model"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {COPILOT_MODELS.map((model) => (
          <SelectItem key={model.id} value={model.id} className="text-xs">
            {model.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { PermissionCatalogGroup, PermissionPreset } from '@/lib/organizations-client';

type ChecklistProps = {
  groups: PermissionCatalogGroup[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** Permissions the signed-in account cannot hand out. */
  lockedKeys?: string[];
};

/** Every platform area a member can be given, as grouped checkboxes. */
export function PermissionChecklist({ groups, value, onChange, disabled, lockedKeys = [] }: ChecklistProps) {
  const toggle = (key: string, checked: boolean) => {
    onChange(checked ? [...new Set([...value, key])] : value.filter(item => item !== key));
  };

  return (
    <div className="space-y-4">
      {groups.map(group => (
        <fieldset key={group.key} className="space-y-2">
          <legend className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {group.name}
          </legend>
          <p className="text-xs text-muted-foreground">{group.description}</p>
          <div className="space-y-1.5">
            {group.permissions.map(permission => {
              const locked = lockedKeys.includes(permission.key);
              const id = `permission-${permission.key}`;
              return (
                <label
                  key={permission.key}
                  htmlFor={id}
                  className={cn(
                    'flex items-start gap-2.5 rounded-md border border-border px-3 py-2 transition-colors',
                    locked ? 'opacity-60' : 'cursor-pointer hover:bg-muted/40',
                  )}
                >
                  <Checkbox
                    id={id}
                    checked={value.includes(permission.key)}
                    onCheckedChange={checked => toggle(permission.key, checked === true)}
                    disabled={disabled || locked}
                    className="mt-0.5"
                    data-testid={`checkbox-${permission.key}`}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">{permission.name}</span>
                    <span className="block text-xs leading-5 text-muted-foreground">{permission.description}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

type PresetProps = {
  presets: PermissionPreset[];
  value: string[];
  onSelect: (permissions: string[]) => void;
  disabled?: boolean;
};

/** One-click access levels above the checkboxes. */
export function PermissionPresetPicker({ presets, value, onSelect, disabled }: PresetProps) {
  const isActive = (preset: PermissionPreset) =>
    preset.permissions.length === value.length
    && preset.permissions.every(permission => value.includes(permission));

  return (
    <div className="flex flex-wrap gap-1.5">
      {presets.map(preset => (
        <Button
          key={preset.key}
          type="button"
          size="sm"
          variant={isActive(preset) ? 'default' : 'outline'}
          onClick={() => onSelect(preset.permissions)}
          disabled={disabled}
          title={preset.description}
          data-testid={`preset-${preset.key}`}
        >
          {preset.name}
        </Button>
      ))}
    </div>
  );
}

/** What this account holds in the organization, grouped for reading. */
export function PermissionSummary({
  groups,
  value,
  role,
}: {
  groups: PermissionCatalogGroup[];
  value: string[];
  role: string;
}) {
  if (role === 'owner') {
    return (
      <p className="text-sm text-muted-foreground">
        As the owner you hold every permission in this organization and cannot be limited.
      </p>
    );
  }

  if (value.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Read-only: you can see this organization's projects and activity, but not change them.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {groups.map(group => {
        const held = group.permissions.filter(permission => value.includes(permission.key));
        if (held.length === 0) return null;
        return (
          <div key={group.key} className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{group.name}</p>
            <div className="flex flex-wrap gap-1.5">
              {held.map(permission => (
                <Badge key={permission.key} variant="secondary" className="text-xs font-medium">
                  {permission.name}
                </Badge>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

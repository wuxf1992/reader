import { t, useI18n } from '../../../shared/i18n/index.ts';
import { useEffect, useRef, useState } from 'react';
import type { ExtensionField, ExtensionForm } from '../../../api/sources.ts';
import { Select } from '../../../ui/select.tsx';
import { Button } from '../../../ui/toolkit.tsx';

export type FormValues = Record<string, unknown>;

export function initialValues(form: ExtensionForm): FormValues {
  const values: FormValues = { ...(form.values ?? {}) };
  for (const field of form.fields) {
    if (values[field.key] === undefined) values[field.key] = field.value ?? (field.type === 'boolean' ? false : '');
  }
  return values;
}

function fileToValue(file: File): Promise<{ name: string; type: string; data: string }> {
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return { name: file.name, type: file.type, data: btoa(binary) };
  });
}

function FieldControl({
  field,
  value,
  disabled,
  onChange,
  onSelectAction,
}: {
  field: ExtensionField;
  value: unknown;
  disabled: boolean;
  onChange(value: unknown): void;
  onSelectAction?(field: ExtensionField, value: string): void;
}) {
  useI18n();
  const common = { 'aria-label': field.label, required: field.required, disabled };
  if (field.type === 'textarea')
    return (
      <textarea
        {...common}
        placeholder={field.placeholder}
        value={String(value ?? '')}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    );
  if (field.type === 'boolean')
    return (
      <input
        {...common}
        type="checkbox"
        checked={value === true}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    );
  if (field.type === 'select')
    return (
      <Select
        {...common}
        value={String(value ?? '')}
        onChange={(event) => {
          const next = event.currentTarget.value;
          onChange(next);
          if (field.changeAction) onSelectAction?.(field, next);
        }}
      >
        {field.options?.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    );
  return (
    <input
      {...common}
      type={field.type === 'password' ? 'password' : field.type === 'number' ? 'number' : 'text'}
      autoComplete={field.type === 'password' ? 'off' : undefined}
      placeholder={field.placeholder}
      min={field.min}
      max={field.max}
      value={value === undefined || value === null ? '' : String(value)}
      onChange={(event) => {
        const raw = event.currentTarget.value;
        onChange(field.type === 'number' ? (raw === '' ? '' : Number(raw)) : raw);
      }}
    />
  );
}

export function FormView({
  form,
  formKey,
  values,
  busy,
  selected,
  onChange,
  onSubmit,
  onSelectAction,
}: {
  form: ExtensionForm;
  formKey: string;
  values: FormValues;
  busy: boolean;
  selected: Set<string>;
  onChange(key: string, value: unknown): void;
  onSubmit(form: ExtensionForm, values: FormValues, formKey: string): void;
  onSelectAction(field: ExtensionField, value: string, form: ExtensionForm, formKey: string): void;
}) {
  useI18n();
  const reads = useRef(new Map<string, symbol>());
  const [fileStatus, setFileStatus] = useState<Record<string, { name: string; failed?: boolean }>>({});
  const blocked = busy || form.fields.some((field) => field.type === 'file' && fileStatus[field.key]);

  useEffect(() => {
    const current = reads.current;
    return () => current.clear();
  }, []);

  const readFile = async (key: string, file?: File) => {
    const clearStatus = () =>
      setFileStatus((previous) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
    onChange(key, '');
    if (!file) {
      reads.current.delete(key);
      clearStatus();
      return;
    }
    const reading = Symbol();
    reads.current.set(key, reading);
    setFileStatus((previous) => ({ ...previous, [key]: { name: file.name } }));
    try {
      const value = await fileToValue(file);
      if (reads.current.get(key) !== reading) return;
      onChange(key, value);
      clearStatus();
    } catch {
      if (reads.current.get(key) !== reading) return;
      setFileStatus((previous) => ({ ...previous, [key]: { name: file.name, failed: true } }));
    } finally {
      if (reads.current.get(key) === reading) reads.current.delete(key);
    }
  };

  return (
    <form
      data-form-id={form.id}
      className={form.layout === 'inline' ? 'extension-form-inline' : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (blocked || reads.current.size) return;
        onSubmit(form, values, formKey);
      }}
    >
      {form.title && (
        <h3>
          {form.title}
          {form.selectionOnly ? t('customSources.forms.selectedCount', { count: selected.size }) : ''}
        </h3>
      )}
      {form.fields.map((field) =>
        field.type === 'file' ? (
          <FileControl
            key={field.key}
            field={field}
            value={values[field.key]}
            status={fileStatus[field.key]}
            disabled={busy}
            onSelect={(file) => void readFile(field.key, file)}
          />
        ) : (
          <label key={field.key} data-field-type={field.type}>
            {field.label}
            <FieldControl
              field={field}
              value={values[field.key]}
              disabled={busy || Boolean(field.changeAction && blocked)}
              onChange={(value) => onChange(field.key, value)}
              onSelectAction={(changed, value) => onSelectAction(changed, value, form, formKey)}
            />
          </label>
        ),
      )}
      <Button type="submit" disabled={blocked}>
        {form.submit}
      </Button>
    </form>
  );
}

function FileControl({
  field,
  value,
  status,
  disabled,
  onSelect,
}: {
  field: ExtensionField;
  value: unknown;
  status?: { name: string; failed?: boolean };
  disabled: boolean;
  onSelect(file?: File): void;
}) {
  useI18n();
  const input = useRef<HTMLInputElement>(null);
  const filename = value && typeof value === 'object' && 'name' in value ? String(value.name) : '';
  useEffect(() => {
    if (input.current && (status?.failed || (!status && !filename))) input.current.value = '';
  }, [filename, status]);

  return (
    <div>
      <label data-field-type="file">
        {field.label}
        <input
          ref={input}
          aria-label={field.label}
          type="file"
          required={field.required && !filename}
          disabled={disabled}
          onChange={(event) => onSelect(event.currentTarget.files?.[0])}
        />
      </label>
      {status ? (
        <small role={status.failed ? 'alert' : 'status'}>
          {status.failed
            ? t('customSources.forms.fileReadFailed', { name: status.name })
            : t('customSources.forms.readingFile', { name: status.name })}
        </small>
      ) : filename ? (
        <small>{t('customSources.selectedFile', { name: filename })}</small>
      ) : null}
      {(status || filename) && (
        <Button
          type="button"
          disabled={disabled}
          onClick={() => {
            if (input.current) input.current.value = '';
            onSelect();
          }}
        >
          {t('customSources.forms.clearFile')}
        </Button>
      )}
    </div>
  );
}

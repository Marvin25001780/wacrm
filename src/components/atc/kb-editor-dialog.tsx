'use client';

// ============================================================
// Editor de artículos de la base de conocimiento (152).
//
// El agente redacta y manda a revisión; el administrador aprueba.
// La base vuelve a validar con RLS, así que este diálogo solo
// evita ofrecer estados que el rol no puede guardar.
//
// El formulario es un componente aparte con `key`: al abrir otro
// artículo se monta de cero y no hay que sincronizar estado con
// efectos ni con setState durante el render.
// ============================================================

import { useState } from 'react';
import { AlertCircle, Loader2, Save } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import {
  kbAllowedStatuses,
  kbStatusMeta,
  type KbArticle,
  type KbStatus,
} from '@/lib/atc/knowledge';

interface KbEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  article: KbArticle | null;
  issueCodes: { code: string; label: string }[];
  onSaved: () => void;
}

export function KbEditorDialog({
  open,
  onOpenChange,
  article,
  issueCodes,
  onSaved,
}: KbEditorDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <KbEditorForm
          key={article?.id ?? 'new'}
          article={article}
          issueCodes={issueCodes}
          onSaved={onSaved}
          onClose={() => onOpenChange(false)}
        />
      )}
    </Dialog>
  );
}

function KbEditorForm({
  article,
  issueCodes,
  onSaved,
  onClose,
}: {
  article: KbArticle | null;
  issueCodes: { code: string; label: string }[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const supabase = createClient();
  const { accountId, accountRole, user } = useAuth();
  const allowedStatuses = kbAllowedStatuses(accountRole);

  const [title, setTitle] = useState(article?.title ?? '');
  const [summary, setSummary] = useState(article?.summary ?? '');
  const [body, setBody] = useState(article?.body ?? '');
  const [issueCode, setIssueCode] = useState(article?.issue_code ?? 'none');
  const [status, setStatus] = useState<KbStatus>(
    article?.status && allowedStatuses.includes(article.status)
      ? article.status
      : 'draft'
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    if (!accountId) return;

    const cleanTitle = title.trim();
    const cleanBody = body.trim();

    if (cleanTitle.length < 3) {
      setError('El título debe tener al menos 3 caracteres.');
      return;
    }
    if (cleanBody.length === 0) {
      setError('El contenido no puede quedar vacío.');
      return;
    }
    if (!allowedStatuses.includes(status)) {
      setError('Su rol no puede guardar el artículo en ese estado.');
      return;
    }

    setSaving(true);
    setError(null);

    const payload = {
      title: cleanTitle,
      summary: summary.trim() || null,
      body: cleanBody,
      issue_code: issueCode === 'none' ? null : issueCode,
      status,
    };

    const { error: saveError } = article
      ? await supabase.from('kb_articles').update(payload).eq('id', article.id)
      : await supabase.from('kb_articles').insert({
          ...payload,
          account_id: accountId,
          created_by: user?.id ?? null,
        });

    setSaving(false);

    if (saveError) {
      console.error('Failed to save KB article:', saveError);
      setError(
        saveError.code === '42P01'
          ? 'Falta aplicar la migración 152 (base de conocimiento).'
          : saveError.message || 'No se pudo guardar el artículo.'
      );
      return;
    }

    toast.success(
      article ? 'Artículo actualizado.' : 'Artículo creado como borrador.'
    );
    onSaved();
    onClose();
  }

  return (
    <DialogContent className="border-border bg-card max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>
          {article ? 'Editar artículo' : 'Nuevo artículo de conocimiento'}
        </DialogTitle>
        <DialogDescription>
          Escriba la respuesta como debe enviarse al cliente. Un administrador
          la valida antes de que el resto del equipo la use.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4 py-1">
        <div className="space-y-2">
          <Label htmlFor="kb-title">Título</Label>
          <Input
            id="kb-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Ej.: Pago reportado y no aplicado"
            className="bg-background"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="kb-summary">Resumen</Label>
          <Input
            id="kb-summary"
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            placeholder="Una línea para encontrarlo rápido"
            className="bg-background"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="kb-issue">Motivo relacionado</Label>
            <Select
              value={issueCode}
              onValueChange={(value) => setIssueCode(value ?? 'none')}
            >
              <SelectTrigger id="kb-issue" className="bg-background">
                <SelectValue placeholder="Sin motivo" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Sin motivo</SelectItem>
                {issueCodes.map((issue) => (
                  <SelectItem key={issue.code} value={issue.code}>
                    {issue.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="kb-status">Estado</Label>
            <Select
              value={status}
              onValueChange={(value) =>
                setStatus((value as KbStatus) ?? 'draft')
              }
            >
              <SelectTrigger id="kb-status" className="bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {allowedStatuses.map((value) => (
                  <SelectItem key={value} value={value}>
                    {kbStatusMeta(value).label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="kb-body">Respuesta validada</Label>
          <Textarea
            id="kb-body"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            rows={10}
            placeholder={'Hola, [nombre].\n\nRevisamos su pago...'}
            className="bg-background font-mono text-xs leading-relaxed"
          />
          <p className="text-muted-foreground text-[11px]">
            Se guarda tal cual, con saltos de línea. Evite datos de otros
            clientes.
          </p>
        </div>

        {error && (
          <div className="border-destructive/40 bg-destructive/10 text-destructive flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={saving}>
          Cancelar
        </Button>
        <Button onClick={handleSave} disabled={saving}>
          {saving ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Save className="mr-2 h-4 w-4" />
          )}
          Guardar
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

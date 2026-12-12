'use client';

// ============================================================
// Base de conocimiento validada (migración 152).
//
// Un artículo nace como borrador, pasa a revisión y solo un
// administrador lo aprueba. Los agentes ven lo aprobado y sus
// propios borradores; el historial conserva cada versión.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  Eye,
  History,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { KbEditorDialog } from '@/components/atc/kb-editor-dialog';
import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import {
  kbCanApprove,
  kbCanEdit,
  kbExcerpt,
  kbStatusMeta,
  KB_STATUSES,
  type KbArticle,
  type KbArticleVersion,
  type KbStatus,
} from '@/lib/atc/knowledge';

interface IssueCode {
  code: string;
  label: string;
}

interface ProfileName {
  user_id: string;
  full_name: string | null;
}

export default function AtcKnowledgePage() {
  const supabase = createClient();
  const { accountId, accountRole, user, canSendMessages } = useAuth();
  const canApprove = kbCanApprove(accountRole);

  const [articles, setArticles] = useState<KbArticle[]>([]);
  const [issues, setIssues] = useState<IssueCode[]>([]);
  const [profiles, setProfiles] = useState<ProfileName[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [missingMigration, setMissingMigration] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | KbStatus>('all');
  const [issueFilter, setIssueFilter] = useState('all');

  const [selected, setSelected] = useState<KbArticle | null>(null);
  const [versions, setVersions] = useState<KbArticleVersion[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<KbArticle | null>(null);

  const load = useCallback(
    async (isRefresh = false) => {
      if (!accountId) return;
      if (isRefresh) setRefreshing(true);

      const [articlesRes, issuesRes, profilesRes] = await Promise.all([
        supabase
          .from('kb_articles')
          .select('*')
          .eq('account_id', accountId)
          .order('updated_at', { ascending: false })
          .limit(500),
        supabase
          .from('atc_issue_codes')
          .select('code, label')
          .eq('account_id', accountId)
          .eq('active', true)
          .order('label', { ascending: true }),
        supabase
          .from('profiles')
          .select('user_id, full_name')
          .eq('account_id', accountId),
      ]);

      if (articlesRes.error) {
        setMissingMigration(articlesRes.error.code === '42P01');
        if (articlesRes.error.code !== '42P01') {
          console.error('Failed to load KB articles:', articlesRes.error);
          setError('No se pudo cargar la base de conocimiento.');
        }
        setArticles([]);
        setIssues([]);
        setProfiles([]);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      setMissingMigration(false);
      setError(null);
      setArticles((articlesRes.data ?? []) as KbArticle[]);
      setIssues((issuesRes.data ?? []) as IssueCode[]);
      setProfiles((profilesRes.data ?? []) as ProfileName[]);
      setLoading(false);
      setRefreshing(false);
    },
    [accountId, supabase]
  );

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  // Historial del artículo abierto.
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;

    supabase
      .from('kb_article_versions')
      .select('*')
      .eq('article_id', selected.id)
      .order('version', { ascending: false })
      .then(({ data, error: historyError }) => {
        if (cancelled) return;
        if (historyError) {
          console.error('Failed to load KB versions:', historyError);
          setVersions([]);
          return;
        }
        setVersions((data ?? []) as KbArticleVersion[]);
      });

    return () => {
      cancelled = true;
    };
  }, [selected, supabase]);

  const profileNames = useMemo(
    () =>
      new Map(profiles.map((profile) => [profile.user_id, profile.full_name])),
    [profiles]
  );
  const issueLabels = useMemo(
    () => new Map(issues.map((issue) => [issue.code, issue.label])),
    [issues]
  );

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();

    return articles.filter((article) => {
      if (statusFilter !== 'all' && article.status !== statusFilter)
        return false;
      if (issueFilter !== 'all' && article.issue_code !== issueFilter) {
        return false;
      }
      if (!term) return true;
      const haystack = [
        article.title,
        article.summary ?? '',
        article.body,
        article.issue_code ?? '',
        issueLabels.get(article.issue_code ?? '') ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [articles, search, statusFilter, issueFilter, issueLabels]);

  const counts = useMemo(
    () => ({
      approved: articles.filter((article) => article.status === 'approved')
        .length,
      review: articles.filter((article) => article.status === 'in_review')
        .length,
      draft: articles.filter((article) => article.status === 'draft').length,
    }),
    [articles]
  );

  function openArticle(article: KbArticle) {
    setSelected(article);
    setVersions([]);
  }

  function openEditor(article: KbArticle | null) {
    setEditing(article);
    setEditorOpen(true);
  }

  async function changeStatus(article: KbArticle, status: KbStatus) {
    const { error: updateError } = await supabase
      .from('kb_articles')
      .update({ status })
      .eq('id', article.id);

    if (updateError) {
      console.error('Failed to change KB status:', updateError);
      toast.error(updateError.message || 'No se pudo cambiar el estado.');
      return;
    }

    toast.success(
      status === 'approved'
        ? 'Artículo aprobado y disponible para el equipo.'
        : 'Artículo archivado.'
    );
    setSelected(null);
    void load(true);
  }

  async function copyArticle(article: KbArticle) {
    try {
      await navigator.clipboard.writeText(article.body);
      toast.success('Respuesta copiada.');
    } catch (copyError) {
      console.error('Failed to copy KB article:', copyError);
      toast.error('El navegador bloqueó el portapapeles.');
    }
  }

  if (loading) {
    return (
      <div className="text-muted-foreground flex items-center justify-center py-24">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Cargando conocimiento…
      </div>
    );
  }

  return (
    <div className="space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Base de conocimiento
          </h1>
          <p className="text-muted-foreground text-sm">
            Respuestas validadas por administración, con versión e historial. Lo
            aprobado es lo único que debe usarse con el cliente.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load(true)}
            disabled={refreshing}
          >
            {refreshing ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Actualizar
          </Button>
          {canSendMessages && (
            <Button size="sm" onClick={() => openEditor(null)}>
              <Plus className="mr-2 h-4 w-4" />
              Nuevo artículo
            </Button>
          )}
        </div>
      </div>

      {missingMigration && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-medium text-amber-700 dark:text-amber-300">
              Falta la migración 152
            </p>
            <p className="text-muted-foreground">
              Ejecute el SQL de base de conocimiento en Supabase para activar
              esta pantalla.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="border-destructive/40 bg-destructive/10 text-destructive rounded-lg border px-4 py-3 text-sm">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant="outline" className="gap-1">
          Aprobados <span className="font-semibold">{counts.approved}</span>
        </Badge>
        <Badge variant="outline" className="gap-1">
          En revisión <span className="font-semibold">{counts.review}</span>
        </Badge>
        <Badge variant="outline" className="gap-1">
          Borradores <span className="font-semibold">{counts.draft}</span>
        </Badge>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar por título, contenido o motivo"
            className="bg-background h-9 pl-8"
          />
        </div>

        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter((value as 'all' | KbStatus) ?? 'all')
          }
        >
          <SelectTrigger className="bg-background h-9 w-40 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos los estados</SelectItem>
            {KB_STATUSES.map((status) => (
              <SelectItem key={status.value} value={status.value}>
                {status.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={issueFilter}
          onValueChange={(value) => setIssueFilter(value ?? 'all')}
        >
          <SelectTrigger className="bg-background h-9 w-48 text-xs">
            <SelectValue placeholder="Todos los motivos" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos los motivos</SelectItem>
            {issues.map((issue) => (
              <SelectItem key={issue.code} value={issue.code}>
                {issue.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {filtered.length === 0 ? (
        <div className="border-border rounded-lg border border-dashed px-4 py-16 text-center">
          <BookOpen className="text-muted-foreground/60 mx-auto h-8 w-8" />
          <p className="mt-2 text-sm font-medium">
            {articles.length === 0
              ? 'Todavía no hay artículos'
              : 'Ningún artículo coincide con el filtro'}
          </p>
          <p className="text-muted-foreground mt-1 text-xs">
            {articles.length === 0 && canSendMessages
              ? 'Cree el primero con una respuesta que ya haya funcionado.'
              : 'Cambie la búsqueda o el estado.'}
          </p>
        </div>
      ) : (
        <div className="border-border bg-card overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Artículo</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>Motivo</TableHead>
                <TableHead className="text-center">Versión</TableHead>
                <TableHead>Actualizado</TableHead>
                <TableHead className="text-right">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((article) => {
                const status = kbStatusMeta(article.status);
                const canEdit = kbCanEdit(
                  article,
                  accountRole,
                  user?.id ?? null
                );

                return (
                  <TableRow key={article.id}>
                    <TableCell className="max-w-[380px]">
                      <button
                        type="button"
                        onClick={() => openArticle(article)}
                        className="block text-left"
                      >
                        <span className="font-medium hover:underline">
                          {article.title}
                        </span>
                        <span className="text-muted-foreground mt-0.5 block truncate text-xs">
                          {article.summary
                            ? kbExcerpt(article.summary, 90)
                            : kbExcerpt(article.body, 90)}
                        </span>
                      </button>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={status.badgeClass}>
                        {status.label}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-xs">
                      {issueLabels.get(article.issue_code ?? '') ??
                        article.issue_code ??
                        '—'}
                    </TableCell>
                    <TableCell className="text-center text-xs tabular-nums">
                      v{article.version}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-xs">
                      {format(new Date(article.updated_at), 'dd/MM/yyyy HH:mm')}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openArticle(article)}
                          title="Ver la respuesta"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void copyArticle(article)}
                          title="Copiar la respuesta"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </Button>
                        {canEdit && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openEditor(article)}
                            title="Editar"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Visor del artículo */}
      <Dialog
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent className="border-border bg-card max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          {selected && (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle className="text-left">
                    {selected.title}
                  </DialogTitle>
                  <Badge
                    variant="outline"
                    className={kbStatusMeta(selected.status).badgeClass}
                  >
                    {kbStatusMeta(selected.status).label}
                  </Badge>
                  <Badge variant="outline" className="text-[10px]">
                    v{selected.version}
                  </Badge>
                </div>
                <DialogDescription className="text-left">
                  {selected.summary ||
                    issueLabels.get(selected.issue_code ?? '') ||
                    'Sin resumen.'}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4">
                <div className="border-border bg-muted/30 rounded-lg border px-4 py-3">
                  <pre className="font-sans text-sm leading-relaxed break-words whitespace-pre-wrap">
                    {selected.body}
                  </pre>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void copyArticle(selected)}
                  >
                    <Copy className="mr-2 h-3.5 w-3.5" />
                    Copiar respuesta
                  </Button>

                  {kbCanEdit(selected, accountRole, user?.id ?? null) && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setSelected(null);
                        openEditor(selected);
                      }}
                    >
                      <Pencil className="mr-2 h-3.5 w-3.5" />
                      Editar
                    </Button>
                  )}

                  {canApprove && selected.status !== 'approved' && (
                    <Button
                      size="sm"
                      onClick={() => void changeStatus(selected, 'approved')}
                    >
                      <Check className="mr-2 h-3.5 w-3.5" />
                      Aprobar
                    </Button>
                  )}

                  {canApprove && selected.status === 'approved' && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void changeStatus(selected, 'archived')}
                    >
                      Archivar
                    </Button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <Meta
                    label="Aprobado por"
                    value={
                      selected.approved_by
                        ? (profileNames.get(selected.approved_by) ??
                          'Administrador')
                        : '—'
                    }
                  />
                  <Meta
                    label="Aprobado el"
                    value={
                      selected.approved_at
                        ? format(
                            new Date(selected.approved_at),
                            'dd/MM/yyyy HH:mm'
                          )
                        : '—'
                    }
                  />
                  <Meta
                    label="Creado por"
                    value={
                      selected.created_by
                        ? (profileNames.get(selected.created_by) ?? 'Agente')
                        : '—'
                    }
                  />
                  <Meta
                    label="Última edición"
                    value={format(
                      new Date(selected.updated_at),
                      'dd/MM/yyyy HH:mm'
                    )}
                  />
                </div>

                <div className="space-y-2">
                  <p className="text-muted-foreground flex items-center gap-2 text-xs font-medium tracking-wide uppercase">
                    <History className="h-3.5 w-3.5" />
                    Historial de versiones
                  </p>
                  {versions.length === 0 ? (
                    <p className="text-muted-foreground text-xs">
                      Sin versiones registradas todavía.
                    </p>
                  ) : (
                    <div className="space-y-1">
                      {versions.map((version) => (
                        <div
                          key={version.id}
                          className="border-border/70 flex items-center justify-between rounded-md border px-3 py-1.5 text-xs"
                        >
                          <span className="font-medium">
                            v{version.version}
                          </span>
                          <span className="text-muted-foreground">
                            {kbStatusMeta(version.status).label}
                          </span>
                          <span className="text-muted-foreground">
                            {version.changed_by
                              ? (profileNames.get(version.changed_by) ??
                                'Agente')
                              : 'Sistema'}
                          </span>
                          <span className="text-muted-foreground">
                            {format(
                              new Date(version.created_at),
                              'dd/MM/yyyy HH:mm'
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <KbEditorDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        article={editing}
        issueCodes={issues}
        onSaved={() => void load(true)}
      />
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-border/70 rounded-md border px-3 py-2">
      <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
        {label}
      </p>
      <p className="truncate">{value}</p>
    </div>
  );
}

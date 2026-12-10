"use client";

// ============================================================
// Admin → Registrations: the public registration switch + applications
// ============================================================
// The switch (super admin) flips site_config "recruitment_status" through
// PUT /api/admin/registration-status. Every admin can search the applications,
// open a resume (10-minute link), and set a review status and private note.
// Only a super admin can delete an application (and its resume).
// ============================================================

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, ExternalLink, Loader2, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { CardsSkeleton } from "@/components/admin/Skeletons";
import { REVIEW_STATUSES, type Application, type ReviewStatus } from "@/lib/applications/types";

interface ApiResult<T> {
  success: boolean;
  data?: T;
  error?: string;
}

interface RegistrationState {
  status: "upcoming" | "open" | "closed";
  statusMode: "auto" | "upcoming" | "open" | "closed";
  registrationStartDate: string;
  registrationEndDate: string;
  source: "database" | "environment";
  updatedAt: string | null;
}

interface Detail {
  application: Application;
  reviewedByLabel?: string | null;
  resume?: { available: boolean; url: string | null; error?: string };
}

const STATUS_LABEL: Record<ReviewStatus, string> = { new: "New", shortlisted: "Shortlisted", accepted: "Accepted", rejected: "Rejected" };
const STATUS_CHIP: Record<ReviewStatus, string> = { new: "", shortlisted: "ad-chip-info", accepted: "ad-chip-ok", rejected: "ad-chip-danger" };

function when(iso: string | null | undefined) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function RegistrationsPage() {
  const [role, setRole] = useState<string | null>(null);
  const [state, setState] = useState<RegistrationState | null>(null);
  const [stateError, setStateError] = useState("");
  const [switching, setSwitching] = useState(false);

  const [apps, setApps] = useState<Application[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [status, setStatus] = useState<"all" | ReviewStatus>("all");

  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [draftStatus, setDraftStatus] = useState<ReviewStatus>("new");
  const [draftNote, setDraftNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const isSuper = role === "super_admin";

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    (async () => {
      try {
        const [me, reg] = await Promise.all([
          fetch("/api/media/me", { cache: "no-store" }).then((r) => r.json() as Promise<ApiResult<{ role: string }>>),
          fetch("/api/admin/registration-status", { cache: "no-store" }).then((r) => r.json() as Promise<ApiResult<RegistrationState>>),
        ]);
        if (me.success && me.data) setRole(me.data.role);
        if (reg.success && reg.data) setState(reg.data);
        else setStateError(reg.error ?? "Could not load the registration status.");
      } catch {
        setStateError("Network error. Please try again.");
      }
    })();
  }, []);

  const listUrl = useCallback(
    (after: string | null) => {
      const p = new URLSearchParams({ limit: "30" });
      if (debounced) p.set("q", debounced);
      if (status !== "all") p.set("status", status);
      if (after) p.set("cursor", after);
      return `/api/admin/applications?${p.toString()}`;
    },
    [debounced, status]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(listUrl(null), { cache: "no-store" });
      const json = (await res.json()) as ApiResult<{ applications: Application[]; nextCursor: string | null }>;
      if (!res.ok || !json.success || !json.data) {
        setError(json.error ?? "Could not load applications.");
        setApps([]);
        setCursor(null);
        return;
      }
      setApps(json.data.applications);
      setCursor(json.data.nextCursor);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [listUrl]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const res = await fetch(listUrl(cursor), { cache: "no-store" });
      const json = (await res.json()) as ApiResult<{ applications: Application[]; nextCursor: string | null }>;
      if (res.ok && json.success && json.data) {
        setApps((prev) => [...prev, ...json.data!.applications]);
        setCursor(json.data.nextCursor);
      } else toast.error(json.error ?? "Could not load more.");
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setLoadingMore(false);
    }
  };

  const setRegistration = async (open: boolean) => {
    if (!isSuper || switching) return;
    setSwitching(true);
    try {
      const res = await fetch("/api/admin/registration-status", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ statusMode: open ? "open" : "closed" }),
      });
      const json = (await res.json()) as ApiResult<RegistrationState>;
      if (!res.ok || !json.success || !json.data) {
        toast.error(json.error ?? "Could not change the setting.");
        return;
      }
      setState(json.data);
      toast.success(open ? "Registrations are now open." : "Registrations are now closed.");
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setSwitching(false);
    }
  };

  const openApplication = async (id: string) => {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    setDetail(null);
    setConfirmDelete(false);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/admin/applications/${id}`, { cache: "no-store" });
      const json = (await res.json()) as ApiResult<Detail>;
      if (!res.ok || !json.success || !json.data) {
        toast.error(json.error ?? "Could not open the application.");
        setOpenId(null);
        return;
      }
      setDetail(json.data);
      setDraftStatus(json.data.application.reviewStatus);
      setDraftNote(json.data.application.reviewNote);
    } catch {
      toast.error("Network error. Please try again.");
      setOpenId(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const saveReview = async () => {
    if (!openId) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/applications/${openId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewStatus: draftStatus, reviewNote: draftNote }),
      });
      const json = (await res.json()) as ApiResult<Detail>;
      if (!res.ok || !json.success || !json.data) {
        toast.error(json.error ?? "Could not save the review.");
        return;
      }
      const updated = json.data.application;
      setApps((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      setDetail((d) => (d ? { ...d, application: updated, reviewedByLabel: json.data!.reviewedByLabel } : d));
      toast.success("Review saved.");
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const deleteApplication = async () => {
    if (!openId) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/applications/${openId}`, { method: "DELETE" });
      const json = (await res.json()) as ApiResult<{ id: string }>;
      if (!res.ok || !json.success) {
        toast.error(json.error ?? "Could not delete the application.");
        return;
      }
      setApps((prev) => prev.filter((a) => a.id !== openId));
      setOpenId(null);
      setConfirmDelete(false);
      toast.success("Application deleted.");
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setDeleting(false);
    }
  };

  const isOn = state?.status === "open";
  const stateText = useMemo(() => {
    if (!state) return "";
    if (state.status === "open") return "Open. The public form accepts applications.";
    if (state.status === "upcoming") return "Not open yet. The public form is hidden.";
    return "Closed. The public form shows the community page.";
  }, [state]);

  return (
    <div className="pb-12">
      <main className="mx-auto max-w-5xl space-y-8">
        <header className="max-w-2xl">
          <p className="ad-eyebrow">Admin</p>
          <h1 className="mt-1 font-lt-display text-3xl font-semibold tracking-[-0.035em] text-sbg-ink">Registrations</h1>
          <p className="mt-2 text-sm leading-relaxed text-sbg-ink-2">
            Turn the public registration form on or off, then review who applied.
          </p>
        </header>

        <section aria-labelledby="switch-heading" className="ad-card ad-card-tint-lilac space-y-3 rounded-[28px] p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 id="switch-heading" className="font-lt-display text-lg font-semibold tracking-[-0.03em] text-sbg-ink">
                Registration portal
              </h2>
              <p className="mt-1 text-sm text-sbg-ink-2" aria-live="polite">
                {state ? stateText : stateError || "Loading…"}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <span className={`ad-chip ${isOn ? "ad-chip-ok" : ""}`}>{state ? (isOn ? "On" : state.status === "upcoming" ? "Upcoming" : "Off") : "…"}</span>
              <button
                type="button"
                role="switch"
                aria-checked={isOn}
                aria-label="Registrations on or off"
                disabled={!isSuper || !state || switching}
                onClick={() => setRegistration(!isOn)}
                className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  isOn ? "border-sbg-lilac-600 bg-sbg-lilac-600" : "border-sbg-ink/20 bg-sbg-ink/10"
                }`}
              >
                <span className={`inline-block h-6 w-6 rounded-full bg-white shadow transition-transform ${isOn ? "translate-x-7" : "translate-x-1"}`} />
                {switching && <Loader2 className="absolute -right-6 h-4 w-4 animate-spin text-sbg-ink-2" aria-hidden="true" />}
              </button>
            </div>
          </div>
          {state && !isSuper && <p className="text-xs text-sbg-ink-2">Only a super admin can change this switch.</p>}
          {state?.source === "environment" && (
            <p className="text-xs text-sbg-ink-2">
              No saved setting yet: the site follows its environment setting. Using the switch saves one.
            </p>
          )}
          {state?.updatedAt && <p className="text-xs text-sbg-ink-3">Last changed {when(state.updatedAt)}</p>}
        </section>

        <section aria-labelledby="apps-heading" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="apps-heading" className="font-lt-display text-lg font-semibold tracking-[-0.03em] text-sbg-ink">
              Applications
            </h2>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <label className="relative block w-full sm:w-64">
                <span className="sr-only">Search applications</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-sbg-ink-3" aria-hidden="true" />
                <input type="search" className="ad-input pl-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, e-mail, roll no" />
              </label>
              <label className="block">
                <span className="sr-only">Filter by review status</span>
                <select className="ad-input" value={status} onChange={(e) => setStatus(e.target.value as "all" | ReviewStatus)}>
                  <option value="all">All statuses</option>
                  {REVIEW_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {error && (
            <p role="alert" className="ad-chip-danger flex items-start gap-2 rounded-2xl border border-red-700/20 p-4 text-sm font-medium">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {error}
            </p>
          )}

          {loading ? (
            <CardsSkeleton count={3} label="Loading applications" />
          ) : apps.length === 0 && !error ? (
            <p className="ad-card rounded-2xl p-6 text-sm text-sbg-ink-2">{debounced || status !== "all" ? "No applications match." : "No applications yet."}</p>
          ) : (
            <ul className="ad-card divide-y divide-sbg-ink/[0.06] overflow-hidden rounded-[28px]">
              {apps.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => openApplication(a.id)}
                    aria-expanded={openId === a.id}
                    className="flex w-full flex-wrap items-center gap-3 p-4 text-left transition-colors hover:bg-sbg-lilac-50"
                  >
                    <div className="min-w-0 flex-1 basis-[12rem]">
                      <p className="truncate font-medium text-sbg-ink">{a.fullName || "Unnamed applicant"}</p>
                      <p className="truncate text-xs text-sbg-ink-2">
                        {[a.wing, a.course, a.year].filter(Boolean).join(" · ")}
                        {a.submittedAt && <span className="text-sbg-ink-3"> · {when(a.submittedAt)}</span>}
                      </p>
                    </div>
                    <span className={`ad-chip ${STATUS_CHIP[a.reviewStatus]} !px-2 !py-0.5 !text-[11px]`}>{STATUS_LABEL[a.reviewStatus]}</span>
                  </button>

                  {openId === a.id && (
                    <div className="space-y-4 border-t border-sbg-ink/[0.06] bg-white/60 p-4 sm:p-5">
                      {detailLoading || !detail ? (
                        <p className="flex items-center gap-2 text-sm text-sbg-ink-2">
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading…
                        </p>
                      ) : (
                        <>
                          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                            {[
                              ["E-mail", detail.application.email],
                              ["Phone", detail.application.phone],
                              ["Roll no", detail.application.rollNumber],
                              ["Course", [detail.application.course, detail.application.branch].filter(Boolean).join(" · ")],
                              ["Year", detail.application.year],
                              ["Wing", detail.application.wing],
                            ].map(([k, v]) => (
                              <div key={k} className="flex gap-2">
                                <dt className="w-16 shrink-0 text-xs font-medium uppercase tracking-wide text-sbg-ink-2">{k}</dt>
                                <dd className="min-w-0 break-words text-sbg-ink">{v || "–"}</dd>
                              </div>
                            ))}
                          </dl>

                          <div className="flex flex-wrap items-center gap-2">
                            {detail.resume?.url ? (
                              <a href={detail.resume.url} target="_blank" rel="noopener noreferrer" className="ad-btn ad-btn-ghost">
                                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> Open resume
                              </a>
                            ) : (
                              <span className="text-xs text-sbg-ink-3">{detail.resume?.error ?? (detail.resume?.available ? "" : "No resume uploaded.")}</span>
                            )}
                            {detail.application.phone && (
                              <a href={`tel:${detail.application.phone.replace(/\s+/g, "")}`} className="ad-btn ad-btn-ghost">
                                Call
                              </a>
                            )}
                            {detail.application.email && (
                              <a href={`mailto:${detail.application.email}`} className="ad-btn ad-btn-ghost">
                                E-mail
                              </a>
                            )}
                          </div>

                          <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
                            <label className="ad-label grid gap-1.5">
                              Review status
                              <select className="ad-input" value={draftStatus} onChange={(e) => setDraftStatus(e.target.value as ReviewStatus)}>
                                {REVIEW_STATUSES.map((s) => (
                                  <option key={s} value={s}>
                                    {STATUS_LABEL[s]}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="ad-label grid gap-1.5">
                              Private note (admins only)
                              <textarea className="ad-input min-h-24" maxLength={2000} value={draftNote} onChange={(e) => setDraftNote(e.target.value)} />
                            </label>
                          </div>
                          {detail.application.reviewedAt && (
                            <p className="text-xs text-sbg-ink-3">
                              Last reviewed {when(detail.application.reviewedAt)}
                              {detail.reviewedByLabel ? ` by ${detail.reviewedByLabel}` : ""}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center gap-2">
                            <button type="button" onClick={saveReview} disabled={saving} className="ad-btn ad-btn-primary">
                              {saving ? "Saving…" : "Save review"}
                            </button>
                            {isSuper &&
                              (confirmDelete ? (
                                <span role="group" aria-label="Confirm deleting this application" className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-medium text-sbg-ink">Delete this application and its resume? This cannot be undone.</span>
                                  <button type="button" onClick={deleteApplication} disabled={deleting} className="ad-btn ad-btn-danger">
                                    {deleting ? "Deleting…" : "Confirm"}
                                  </button>
                                  <button type="button" onClick={() => setConfirmDelete(false)} disabled={deleting} className="ad-btn ad-btn-ghost">
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button type="button" onClick={() => setConfirmDelete(true)} className="ad-btn ad-btn-danger" aria-label="Delete application">
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
                                </button>
                              ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {cursor && !loading && (
            <div className="flex justify-center">
              <button type="button" onClick={loadMore} disabled={loadingMore} className="ad-btn ad-btn-ghost">
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
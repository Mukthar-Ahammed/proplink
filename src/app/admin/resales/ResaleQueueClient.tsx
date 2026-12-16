"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { FlipperResaleStatus, InvestorType } from "@/generated/prisma/enums";
import type {
  AdminResaleQueueItem,
  AdminResaleSummary,
} from "@/services/admin/flipperResaleAdminService";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { formatPenceGBP } from "@/components/listings/wizardTypes";

export function ResaleQueueClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const statusParam =
    (searchParams.get("status") as FlipperResaleStatus | "ALL") ||
    FlipperResaleStatus.SUBMITTED;
  const subtypeParam = searchParams.get("investorType") || "ALL";
  const searchParam = searchParams.get("search") || "";
  const sortParam = (searchParams.get("sort") as "oldest" | "newest") || "oldest";
  const pageParam = parseInt(searchParams.get("page") || "1", 10);

  const [statusFilter, setStatusFilter] = useState<FlipperResaleStatus | "ALL">(
    statusParam,
  );
  const [subtypeFilter, setSubtypeFilter] = useState<string>(subtypeParam);
  const [search, setSearch] = useState(searchParam);
  const [sortOrder, setSortOrder] = useState<"oldest" | "newest">(sortParam);
  const [page, setPage] = useState(pageParam);

  const [summary, setSummary] = useState<AdminResaleSummary | null>(null);
  const [queue, setQueue] = useState<AdminResaleQueueItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const updateUrl = useCallback(
    (newParams: {
      status?: string;
      investorType?: string;
      search?: string;
      sort?: string;
      page?: number;
    }) => {
      const params = new URLSearchParams(searchParams.toString());
      if (newParams.status !== undefined) {
        if (newParams.status === FlipperResaleStatus.SUBMITTED) params.delete("status");
        else params.set("status", newParams.status);
      }
      if (newParams.investorType !== undefined) {
        if (newParams.investorType === "ALL") params.delete("investorType");
        else params.set("investorType", newParams.investorType);
      }
      if (newParams.search !== undefined) {
        if (!newParams.search.trim()) params.delete("search");
        else params.set("search", newParams.search.trim());
      }
      if (newParams.sort !== undefined) {
        if (newParams.sort === "oldest") params.delete("sort");
        else params.set("sort", newParams.sort);
      }
      if (newParams.page !== undefined) {
        if (newParams.page === 1) params.delete("page");
        else params.set("page", newParams.page.toString());
      }

      router.push(`/admin/resales?${params.toString()}`);
    },
    [router, searchParams],
  );

  const fetchSummary = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/resales/summary");
      if (res.ok) {
        const data = await res.json();
        setSummary(data);
      }
    } catch (err) {
      console.error("Failed to fetch resale summary:", err);
    }
  }, []);

  const fetchQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "ALL") params.set("status", statusFilter);
      if (subtypeFilter !== "ALL") params.set("investorType", subtypeFilter);
      if (search.trim()) params.set("search", search.trim());
      if (sortOrder) params.set("sort", sortOrder);
      params.set("page", page.toString());
      params.set("pageSize", "10");

      const res = await fetch(`/api/admin/resales?${params.toString()}`);
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || "Failed to load resale moderation queue");
      }
      const data = await res.json();
      setQueue(data.items ?? []);
      setTotal(data.total ?? 0);
      setTotalPages(data.totalPages ?? 1);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load queue");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, subtypeFilter, search, sortOrder, page]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchSummary();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchSummary]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchQueue();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchQueue]);

  const handleStatusChange = (newStatus: FlipperResaleStatus | "ALL") => {
    setStatusFilter(newStatus);
    setPage(1);
    updateUrl({ status: newStatus, page: 1 });
  };

  const handleSubtypeChange = (newSubtype: string) => {
    setSubtypeFilter(newSubtype);
    setPage(1);
    updateUrl({ investorType: newSubtype, page: 1 });
  };

  const handleSearchChange = (val: string) => {
    setSearch(val);
    setPage(1);
    updateUrl({ search: val, page: 1 });
  };

  const handleSortChange = (newSort: "oldest" | "newest") => {
    setSortOrder(newSort);
    setPage(1);
    updateUrl({ sort: newSort, page: 1 });
  };

  const handlePageChange = (newPage: number) => {
    if (newPage >= 1 && newPage <= totalPages) {
      setPage(newPage);
      updateUrl({ page: newPage });
    }
  };

  const oldestPendingText = summary?.oldestPendingSubmittedAt
    ? formatAge(new Date(summary.oldestPendingSubmittedAt).toISOString())
    : "None";

  return (
    <div className="space-y-6">
      {/* Header */}
      <AdminPageHeader
        title="Flipper Resale Moderation Studio"
        description="Review investor flipper resale submissions, inspect refurbishment economics, and publish distinct resale listings."
        badge={
          summary && summary.pendingCount > 0
            ? { label: `${summary.pendingCount} pending review`, tone: "warning" }
            : { label: "All clear", tone: "success" }
        }
      />

      {/* Queue Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="rounded-xl border border-warning/30 bg-warning/5 p-4 space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted">
            Pending Resales
          </p>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-black tabular-nums text-primary">
              {summary?.pendingCount ?? "—"}
            </span>
            <span className="text-[11px] font-semibold text-warning">
              Requires review
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-success/30 bg-success/5 p-4 space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted">
            Approved Resales
          </p>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-black tabular-nums text-primary">
              {summary?.approvedCount ?? "—"}
            </span>
            <span className="text-[11px] font-semibold text-success">Published LIVE</span>
          </div>
        </div>

        <div className="rounded-xl border border-danger/30 bg-danger/5 p-4 space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted">
            Rejected Resales
          </p>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-black tabular-nums text-primary">
              {summary?.rejectedCount ?? "—"}
            </span>
            <span className="text-[11px] font-semibold text-danger">
              Investor Revision
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-line bg-white p-4 space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted">
            Oldest Waiting Age
          </p>
          <div className="flex items-baseline justify-between">
            <span className="text-lg font-bold text-primary truncate">
              {oldestPendingText}
            </span>
            {summary?.oldestPendingSubmittedAt && (
              <span className="text-[10px] font-semibold text-muted">FIFO order</span>
            )}
          </div>
        </div>
      </div>

      {/* Filter Tabs & Search Bar */}
      <div className="bg-white p-4 rounded-xl border border-line shadow-xs space-y-4">
        {/* Status Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-line pb-3">
          <button
            onClick={() => handleStatusChange(FlipperResaleStatus.SUBMITTED)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              statusFilter === FlipperResaleStatus.SUBMITTED
                ? "bg-primary text-white"
                : "text-secondary hover:bg-surface"
            }`}
          >
            Pending Review ({summary?.pendingCount ?? 0})
          </button>
          <button
            onClick={() => handleStatusChange(FlipperResaleStatus.APPROVED)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              statusFilter === FlipperResaleStatus.APPROVED
                ? "bg-success text-white"
                : "text-secondary hover:bg-surface"
            }`}
          >
            Approved ({summary?.approvedCount ?? 0})
          </button>
          <button
            onClick={() => handleStatusChange(FlipperResaleStatus.REJECTED)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              statusFilter === FlipperResaleStatus.REJECTED
                ? "bg-danger text-white"
                : "text-secondary hover:bg-surface"
            }`}
          >
            Rejected ({summary?.rejectedCount ?? 0})
          </button>
          <button
            onClick={() => handleStatusChange("ALL")}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              statusFilter === "ALL"
                ? "bg-accent text-white"
                : "text-secondary hover:bg-surface"
            }`}
          >
            All Resales ({summary?.totalCount ?? 0})
          </button>
        </div>

        {/* Search, Subtype & Sort Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-[10px] font-bold text-muted uppercase mb-1">
              Search Resale Property / Investor
            </label>
            <input
              type="text"
              placeholder="Search by property title, city, or investor name/email..."
              value={search}
              onChange={(e) => handleSearchChange(e.target.value)}
              className="w-full text-xs border border-line rounded-lg p-2 focus:ring-accent focus:border-accent"
            />
          </div>

          <div>
            <label
              htmlFor="resale-subtype-filter"
              className="block text-[10px] font-bold text-muted uppercase mb-1"
            >
              Investor Subtype
            </label>
            <select
              id="resale-subtype-filter"
              value={subtypeFilter}
              onChange={(e) => handleSubtypeChange(e.target.value)}
              className="w-full text-xs border border-line rounded-lg p-2 focus:ring-accent focus:border-accent"
            >
              <option value="ALL">All Subtypes</option>
              <option value={InvestorType.FLIPPER}>FLIPPER</option>
              <option value={InvestorType.BOTH}>BOTH</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="resale-sort-order"
              className="block text-[10px] font-bold text-muted uppercase mb-1"
            >
              Sort Order
            </label>
            <select
              id="resale-sort-order"
              value={sortOrder}
              onChange={(e) => handleSortChange(e.target.value as "oldest" | "newest")}
              className="w-full text-xs border border-line rounded-lg p-2 focus:ring-accent focus:border-accent"
            >
              <option value="oldest">Oldest First (FIFO)</option>
              <option value="newest">Newest First</option>
            </select>
          </div>
        </div>
      </div>

      {/* Queue Table */}
      {loading ? (
        <div className="bg-white p-12 rounded-xl border border-line text-center text-xs text-muted">
          Loading flipper resales...
        </div>
      ) : error ? (
        <div className="bg-danger/5 border border-danger/30 p-4 rounded-xl text-danger text-xs">
          {error}
        </div>
      ) : queue.length === 0 ? (
        <div className="bg-white p-12 rounded-xl border border-line text-center space-y-2">
          <p className="text-sm font-semibold text-primary">No resales found</p>
          <p className="text-xs text-muted">
            No flipper resale submissions match your selected status, subtype, or search
            criteria.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-line shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-line text-xs">
              <thead className="bg-surface">
                <tr>
                  <th className="px-4 py-3 text-left font-bold uppercase tracking-wider text-muted">
                    Property
                  </th>
                  <th className="px-4 py-3 text-left font-bold uppercase tracking-wider text-muted">
                    Asking Price (Est.)
                  </th>
                  <th className="px-4 py-3 text-left font-bold uppercase tracking-wider text-muted">
                    Estimated Profit
                  </th>
                  <th className="px-4 py-3 text-left font-bold uppercase tracking-wider text-muted">
                    Investor / Subtype
                  </th>
                  <th className="px-4 py-3 text-left font-bold uppercase tracking-wider text-muted">
                    Resale Status
                  </th>
                  <th className="px-4 py-3 text-left font-bold uppercase tracking-wider text-muted">
                    Submitted / Waiting
                  </th>
                  <th className="px-4 py-3 text-right font-bold uppercase tracking-wider text-muted">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {queue.map((item) => {
                  const waitingAge = item.submittedAt
                    ? formatAge(new Date(item.submittedAt).toISOString())
                    : "Draft";

                  return (
                    <tr key={item.id} className="hover:bg-surface/50 transition-colors">
                      <td className="px-4 py-3">
                        <div className="font-bold text-primary">{item.propertyTitle}</div>
                        <div className="text-[11px] text-muted">
                          {item.city}, {item.postcode}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-extrabold text-primary">
                        {formatPenceGBP(item.estimatedAskingPriceGBP * 100)}
                      </td>
                      <td className="px-4 py-3 font-bold text-success">
                        £{item.estimatedProfitGBP.toLocaleString()}
                        <span className="text-[10px] text-muted font-normal block">
                          Advisory
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-primary">
                          {item.investorName}
                        </div>
                        <div className="text-[11px] text-accent font-bold">
                          {item.investorType ?? "FLIPPER"}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={item.status} />
                      </td>
                      <td className="px-4 py-3 text-muted">
                        <div>
                          {item.submittedAt
                            ? new Date(item.submittedAt).toLocaleDateString("en-GB", {
                                day: "2-digit",
                                month: "short",
                                year: "numeric",
                              })
                            : "Drafting"}
                        </div>
                        <div className="text-[10px] font-semibold text-warning">
                          {waitingAge}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/admin/resales/${item.id}`}
                          className="inline-flex items-center px-3 py-1.5 text-xs font-semibold rounded-lg bg-accent text-white hover:bg-accent/90 transition-colors shadow-xs"
                        >
                          Review Studio →
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div className="p-4 border-t border-line bg-surface flex items-center justify-between text-xs">
              <span className="text-muted">
                Showing page <strong className="text-primary">{page}</strong> of{" "}
                <strong className="text-primary">{totalPages}</strong> ({total} total
                items)
              </span>

              <div className="flex gap-2">
                <button
                  onClick={() => handlePageChange(page - 1)}
                  disabled={page <= 1}
                  className="px-3 py-1.5 font-semibold border border-line rounded bg-white hover:bg-surface disabled:opacity-40 disabled:cursor-not-allowed text-secondary transition-colors"
                >
                  ← Previous
                </button>
                <button
                  onClick={() => handlePageChange(page + 1)}
                  disabled={page >= totalPages}
                  className="px-3 py-1.5 font-semibold border border-line rounded bg-white hover:bg-surface disabled:opacity-40 disabled:cursor-not-allowed text-secondary transition-colors"
                >
                  Next →
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function formatAge(iso: string): string {
  const delta = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(delta / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return `Waiting ${days}d ${remHrs}h`;
}

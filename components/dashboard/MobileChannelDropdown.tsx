"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";

interface PlatformSummary {
  name: string;
  sold: number;
  returns: number;
  rto: number;
  customer: number;
  rate: number;
  rtoRate: number;
  custRate: number;
}

export default function MobileChannelDropdown({
  channels,
}: {
  channels: PlatformSummary[];
}) {
  const [isOpen, setIsOpen] = useState(false);

  if (!channels || channels.length === 0) return null;

  return (
    <div className="pt-2.5 border-t border-gray-100">
      {/* Dropdown Toggle Header */}
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full flex items-center justify-between py-1 group select-none active:opacity-75 transition-opacity"
        aria-expanded={isOpen}
      >
        <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">
          Channel Performance
        </span>
        <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-gray-100/90 text-gray-600 transition-colors">
          <span className="text-[11px] font-semibold">
            {isOpen ? "Hide" : `${channels.length} Channels`}
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform duration-200 text-gray-500 ${
              isOpen ? "rotate-180" : ""
            }`}
          />
        </div>
      </button>

      {/* Expandable Channel List (Default Closed) */}
      {isOpen && (
        <div className="space-y-1.5 pt-2">
          {channels.map((p) => (
            <div
              key={p.name}
              className="p-2.5 rounded-xl bg-gray-50/80 border border-gray-100 flex items-center justify-between"
            >
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-xs text-gray-900">{p.name}</span>
                  <span className="text-[10px] text-gray-400 font-medium">
                    ({p.sold} Sold • {p.returns} Ret)
                  </span>
                </div>
                <p className="text-[10px] text-gray-500 font-medium mt-0.5">
                  RTO: <strong className="text-rose-600 font-bold">{p.rto}</strong>{" "}
                  <span className="text-gray-400 font-semibold">
                    ({p.rtoRate.toFixed(1)}%)
                  </span>{" "}
                  • Cust:{" "}
                  <strong className="text-amber-600 font-bold">{p.customer}</strong>{" "}
                  <span className="text-gray-400 font-semibold">
                    ({p.custRate.toFixed(1)}%)
                  </span>
                </p>
              </div>
              <span
                className={`text-[11px] font-bold px-2 py-0.5 rounded-lg ${
                  p.rate > 20
                    ? "bg-rose-50 text-rose-700"
                    : "bg-emerald-50 text-emerald-700"
                }`}
              >
                {p.rate.toFixed(1)}%
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

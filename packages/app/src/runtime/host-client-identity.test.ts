import { describe, expect, it } from "vitest";
import {
  canShowHostTeam,
  formatHostClientIdentityLabel,
  resolveHostClientIdentity,
} from "./host-client-identity";

describe("host client identity", () => {
  it("prefers the daemon's live identity over the stale host profile", () => {
    expect(
      resolveHostClientIdentity({
        host: { clientName: "旧名字", role: "member" },
        daemon: { clientName: "少爷", clientRole: "admin" },
      }),
    ).toEqual({
      clientName: "少爷",
      clientRole: "admin",
      authoritative: true,
    });
  });

  it("treats null daemon identity as authoritative instead of restoring a cached admin role", () => {
    expect(
      resolveHostClientIdentity({
        host: { clientName: "旧名字", role: "admin" },
        daemon: { clientName: null, clientRole: null },
      }),
    ).toEqual({
      clientName: null,
      clientRole: null,
      authoritative: true,
    });
  });

  it("falls back to the host profile only for daemons that do not report identity", () => {
    expect(
      resolveHostClientIdentity({
        host: { clientName: "少爷", role: "admin" },
        daemon: null,
      }),
    ).toEqual({
      clientName: "少爷",
      clientRole: "admin",
      authoritative: false,
    });
  });

  it("shows the role type only for admins", () => {
    expect(
      formatHostClientIdentityLabel({ clientName: "少爷", clientRole: "admin" }, "管理员"),
    ).toBe("少爷 · 管理员");
    expect(
      formatHostClientIdentityLabel({ clientName: "村长", clientRole: "member" }, "管理员"),
    ).toBe("村长");
    expect(
      formatHostClientIdentityLabel({ clientName: null, clientRole: null }, "管理员"),
    ).toBeNull();
  });

  it("shows the team entry only for a named admin", () => {
    expect(canShowHostTeam({ clientName: "少爷", clientRole: "admin" })).toBe(true);
    expect(canShowHostTeam({ clientName: "村长", clientRole: "member" })).toBe(false);
    expect(canShowHostTeam({ clientName: null, clientRole: "admin" })).toBe(false);
  });
});

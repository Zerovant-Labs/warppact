//// Unit tests for WarpPact V2 pure policy evaluator (v2/policy/types, time, eval).

use aiken/collection/list
use cardano/transaction.{OutputReference}
use v2/policy/eval
use v2/policy/time
use v2/policy/types.{
  Allocate, Asset, AssetThreshold, Balance, Cancel, Close, Configure, Counter,
  Create, Envelope, Fee, Finish, Fund, Grant, HourSpan, Merchant, Owners, Pay,
  Recovery, Rotate, Rule, Settings, Start, State, Sweep, Window, Withdraw,
  ada_asset, day_ms, kind_custom, kind_day, kind_life, kind_month, kind_week,
  max_uint, scope_grant, scope_merchant, scope_vault, vault_id_from_policy,
  week_ms,
}

const p_vault = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const v_id = vault_id_from_policy(p_vault)

const usdm_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const usdm_name = #"5553444d"

const fake_usdm_policy = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

fn usdm_asset() -> Asset {
  Asset { policy: usdm_policy, name: usdm_name }
}

const k_owner1 = #"11111111111111111111111111111111111111111111111111111111"

const k_owner2 = #"11111111111111111111111111111111111111111111111111111112"

const k_owner3 = #"11111111111111111111111111111111111111111111111111111113"

const k_delegate1 = #"22222222222222222222222222222222222222222222222222222221"

const k_delegate2 = #"22222222222222222222222222222222222222222222222222222222"

const k_session1 = #"33333333333333333333333333333333333333333333333333333331"

const k_rec1 = #"44444444444444444444444444444444444444444444444444444441"

const k_app1 = #"55555555555555555555555555555555555555555555555555555551"

const k_app2 = #"55555555555555555555555555555555555555555555555555555552"

const g_id1 = #"6666666666666666666666666666666666666666666666666666666666666661"

const g_id2 = #"6666666666666666666666666666666666666666666666666666666666666662"

const m_id1 = #"7777777777777777777777777777777777777777777777777777777777777771"

const m_id2 = #"7777777777777777777777777777777777777777777777777777777777777772"

const m_id3 = #"7777777777777777777777777777777777777777777777777777777777777773"

const m_addr1 = #"6033333333333333333333333333333333333333333333333333333331"

const m_addr2 = #"6033333333333333333333333333333333333333333333333333333332"

const m_addr3 = #"6033333333333333333333333333333333333333333333333333333333"

const fee_dest = #"6099999999999999999999999999999999999999999999999999999999"

const denied_addr = #"6088888888888888888888888888888888888888888888888888888888"

const intent1 = #"9999999999999999999999999999999999999999999999999999999999999991"

const datum_hash1 = #"8888888888888888888888888888888888888888888888888888888888888881"

fn dummy_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"abababababababababababababababababababababababababababababababab",
    output_index: 0,
  }
}

fn base_rule(
  asset: Asset,
  single: Option<Int>,
  total: Option<Int>,
  count: Option<Int>,
  windows: List<Window>,
  hours: List<HourSpan>,
  approval_above: Option<Int>,
) -> Rule {
  Rule {
    asset,
    single,
    total,
    count,
    windows,
    hours,
    approval_above,
    max_network_fee: 2000000,
    max_attachment: 2000000,
    max_collateral: 5000000,
  }
}

fn base_state() -> State {
  let ada = ada_asset()
  let vr = base_rule(ada, Some(10000000), Some(50000000), Some(20), [], [], None)
  let gr = base_rule(ada, Some(5000000), Some(25000000), Some(10), [], [], None)
  let mr = base_rule(ada, Some(5000000), Some(20000000), Some(10), [], [], None)
  State {
    version: 1,
    nonce: 0,
    owners: Owners { threshold: 1, keys: [k_owner1, k_owner2] },
    recovery: Some(
      Recovery {
        owners: Owners { threshold: 1, keys: [k_rec1] },
        delay_ms: 604800000,
      },
    ),
    paused: False,
    reserve: 5000000,
    balances: [Balance { asset: ada, principal: 100000000, accrued: 0 }],
    settings: Settings {
      vault_rules: [vr],
      merchants: [
        Merchant { id: m_id1, address_data: m_addr1, rules: [mr] },
        Merchant { id: m_id2, address_data: m_addr2, rules: [mr] },
        Merchant { id: m_id3, address_data: m_addr3, rules: [mr] },
      ],
      denied_addresses: [denied_addr],
      fee: Fee {
        bps: 25,
        destination: fee_dest,
        threshold_by_asset: [AssetThreshold { asset: ada, threshold: 10000 }],
      },
      approval_owners: Owners { threshold: 2, keys: [k_app1, k_app2] },
    },
    grants: [
      Grant {
        id: g_id1,
        key: k_delegate1,
        session_key: None,
        start: 0,
        end: 2000000000000,
        active: True,
        rules: [gr],
      },
    ],
    counters: [],
    pending: None,
  }
}

// --------------------------------------------------- vectors.json parity ---

test vectors_payments_25_bps() {
  let ada = ada_asset()
  let s =
    State {
      ..base_state(),
      balances: [Balance { asset: ada, principal: 2005000, accrued: 0 }],
    }
  let p399 =
    eval.evaluate(
      v_id,
      s,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 399, intent: intent1 },
      1000,
      2000,
    )
  let p400 =
    eval.evaluate(
      v_id,
      s,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 400, intent: intent1 },
      1000,
      2000,
    )
  let p2000000 =
    eval.evaluate(
      v_id,
      s,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 2000000,
        intent: intent1,
      },
      1000,
      2000,
    )
  let p2000001 =
    eval.evaluate(
      v_id,
      s,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 2000001,
        intent: intent1,
      },
      1000,
      2000,
    )
  expect Some(s399) = p399
  expect Some(s400) = p400
  expect Some(s2m) = p2000000
  expect Some(b399) = eval.find_balance(s399.balances, ada)
  expect Some(b400) = eval.find_balance(s400.balances, ada)
  expect Some(b2m) = eval.find_balance(s2m.balances, ada)
  and {
    b399.principal == 2005000 - 399,
    b399.accrued == 0,
    b400.principal == 2005000 - 401,
    b400.accrued == 1,
    b2m.principal == 0,
    b2m.accrued == 5000,
    p2000001 == None,
  }
}

test vectors_day_boundary() {
  let w =
    Window {
      kind: kind_day,
      anchor_ms: 0,
      length_ms: day_ms,
      cap: Some(1000000),
      count: None,
    }
  and {
    time.window_period_index(w, 86399000, 86400000) == Some(0),
    time.window_period_index(w, 86399000, 86400001) == None,
  }
}

// ------------------------------------------------ C-GAP-03 & C-INV-08 ---

test c_gap_03_day_week_month_custom_resets_and_inv_08() {
  let ada = ada_asset()
  let windows =
    [
      Window {
        kind: kind_day,
        anchor_ms: 0,
        length_ms: day_ms,
        cap: Some(5000000),
        count: Some(1),
      },
      Window {
        kind: kind_week,
        anchor_ms: 0,
        length_ms: week_ms,
        cap: Some(8000000),
        count: None,
      },
      Window {
        kind: kind_month,
        anchor_ms: 0,
        length_ms: 0,
        cap: Some(12000000),
        count: None,
      },
      Window {
        kind: kind_custom,
        anchor_ms: 1709164800000,
        length_ms: 3600000,
        cap: Some(5000000),
        count: None,
      },
    ]
  let vr = base_rule(ada, Some(10000000), Some(50000000), None, windows, [], None)
  let s0 =
    State {
      ..base_state(),
      settings: Settings { ..base_state().settings, vault_rules: [vr] },
    }
  // 2024-02-29T00:00:00Z = 1709164800000 (Thu in leap month Feb 2024)
  let t0_lo = 1709164800000
  let t0_hi = 1709164860000
  // First spend 3_000_000 -> fee 7_500 -> debit 3_007_500
  expect Some(s1) =
    eval.evaluate(
      v_id,
      s0,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 3000000,
        intent: intent1,
      },
      t0_lo,
      t0_hi,
    )
  // Same day fails due to day count == 1
  let same_day_fail =
    eval.evaluate(
      v_id,
      s1,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 1000,
        intent: intent1,
      },
      t0_lo + 60000,
      t0_hi + 60000,
    )
  // Cross-custom boundary fails (INV-08): 1709168399000..1709168401000
  let cross_custom_fail =
    eval.evaluate(
      v_id,
      s1,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 1000,
        intent: intent1,
      },
      1709168399000,
      1709168401000,
    )
  // Next day (2024-03-01T00:00:00Z = 1709251200000): day/month/custom lazily reset, week stays same!
  // Week cap 8_000_000 already spent 3_007_500 -> 4_000_000 (debit 4_010_000) fits, total week = 7_017_500
  expect Some(s2) =
    eval.evaluate(
      v_id,
      s1,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 4000000,
        intent: intent1,
      },
      1709251200000,
      1709251260000,
    )
  // Time regression back to Feb 29 rejected!
  let regression_fail =
    eval.evaluate(
      v_id,
      s2,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 1000,
        intent: intent1,
      },
      t0_lo + 3600000,
      t0_hi + 3600000,
    )
  // Next Monday (2024-03-04T00:00:00Z = 1709510400000): week lazily resets too!
  expect Some(s3) =
    eval.evaluate(
      v_id,
      s2,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 4000000,
        intent: intent1,
      },
      1709510400000,
      1709510460000,
    )
  expect Some(wk_c) =
    eval.find_counter(s3.counters, scope_vault, v_id, ada, kind_week)
  and {
    same_day_fail == None,
    cross_custom_fail == None,
    regression_fail == None,
    wk_c.spent == 4010000,
    wk_c.count == 1,
  }
}

test c_inv_08_leap_and_century_month_boundaries() {
  let w_month =
    Window {
      kind: kind_month,
      anchor_ms: 0,
      length_ms: 0,
      cap: None,
      count: None,
    }
  let w_week =
    Window {
      kind: kind_week,
      anchor_ms: 0,
      length_ms: week_ms,
      cap: None,
      count: None,
    }
  // 2024-02-28T23:59:00Z .. 2024-02-29T00:01:00Z -> same leap month (Feb 2024)
  let leap_same =
    time.window_period_index(w_month, 1709164740000, 1709164860000)
  // 2024-02-29T23:59:00Z .. 2024-03-01T00:00:01Z -> crosses Feb->Mar 2024 -> None
  let leap_cross =
    time.window_period_index(w_month, 1709251140000, 1709251201000)
  // 2025-02-28T23:59:00Z .. 2025-03-01T00:00:01Z -> non-leap crosses Feb->Mar 2025 -> None
  let non_leap_cross =
    time.window_period_index(w_month, 1740787140000, 1740787201000)
  // 2100-02-28T23:59:00Z .. 2100-03-01T00:00:01Z -> 2100 is non-leap century -> None
  let y2100_cross =
    time.window_period_index(w_month, 4107542340000, 4107542401000)
  // 2000-02-28T23:59:00Z .. 2000-02-29T00:01:00Z -> 2000 is leap century -> same month
  let y2000_leap_same =
    time.window_period_index(w_month, 951782340000, 951782460000)
  // Monday week boundary: 1970-01-04T23:59:59Z..1970-01-05T00:00:00Z ok, +1ms denied
  let mon_ok = time.window_period_index(w_week, 345599000, 345600000)
  let mon_cross = time.window_period_index(w_week, 345599000, 345600001)
  and {
    leap_same == Some(2024 * 12 + 2 - 1),
    leap_cross == None,
    non_leap_cross == None,
    y2100_cross == None,
    y2000_leap_same == Some(2000 * 12 + 2 - 1),
    mon_ok == Some(0),
    mon_cross == None,
  }
}

test c_v2_05_utc_hour_windows() {
  let ada = ada_asset()
  let vr =
    base_rule(
      ada,
      Some(10000000),
      Some(50000000),
      None,
      [],
      [HourSpan { start: 9, end: 17 }],
      None,
    )
  let s =
    State {
      ..base_state(),
      settings: Settings { ..base_state().settings, vault_rules: [vr] },
    }
  // 09:00:00Z..09:01:00Z (9*3600000 = 32400000) -> allowed
  let ok =
    eval.evaluate(
      v_id,
      s,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 100000,
        intent: intent1,
      },
      32400000,
      32460000,
    )
  // 16:59:00Z..17:00:00Z (17*3600000 = 61200000, upper-1 is hour 16) -> allowed
  let edge_ok =
    eval.evaluate(
      v_id,
      s,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 100000,
        intent: intent1,
      },
      61140000,
      61200000,
    )
  // 16:59:00Z..17:00:01Z (upper-1 is hour 17) -> denied
  let edge_deny =
    eval.evaluate(
      v_id,
      s,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 100000,
        intent: intent1,
      },
      61140000,
      61200001,
    )
  // > 120s interval -> denied
  let long_interval_deny =
    eval.evaluate(
      v_id,
      s,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 100000,
        intent: intent1,
      },
      32400000,
      32520001,
    )
  and {
    ok != None,
    edge_ok != None,
    edge_deny == None,
    long_interval_deny == None,
  }
}

// ----------------------------------------- C-GAP-04 & C-GAP-05 & C-WP-05 ---

test c_gap_04_05_multiple_merchants_specific_limits() {
  let ada = ada_asset()
  let mr1 = base_rule(ada, Some(1000000), Some(3000000), Some(2), [], [], None)
  let mr2 = base_rule(ada, Some(4000000), Some(10000000), Some(5), [], [], None)
  let s0 =
    State {
      ..base_state(),
      settings: Settings {
        ..base_state().settings,
        merchants: [
          Merchant { id: m_id1, address_data: m_addr1, rules: [mr1] },
          Merchant { id: m_id2, address_data: m_addr2, rules: [mr2] },
          Merchant { id: m_id3, address_data: m_addr3, rules: [mr2] },
        ],
      },
    }
  // m1 rejects 1_000_000 (debit 1_002_500 > m1 single 1_000_000), while m2 allows 2_000_000!
  let m1_over =
    eval.evaluate(
      v_id,
      s0,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 1000000,
        intent: intent1,
      },
      1000,
      2000,
    )
  expect Some(s1) =
    eval.evaluate(
      v_id,
      s0,
      Pay {
        grant: g_id1,
        merchant: m_id2,
        asset: ada,
        q: 2000000,
        intent: intent1,
      },
      1000,
      2000,
    )
  expect Some(s2) =
    eval.evaluate(
      v_id,
      s1,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 500000,
        intent: intent1,
      },
      1000,
      2000,
    )
  expect Some(c_m1) =
    eval.find_counter(s2.counters, scope_merchant, m_id1, ada, kind_life)
  expect Some(c_m2) =
    eval.find_counter(s2.counters, scope_merchant, m_id2, ada, kind_life)
  and {
    m1_over == None,
    c_m1.spent == 501250,
    c_m1.count == 1,
    c_m2.spent == 2005000,
    c_m2.count == 1,
  }
}

test c_wp_05_denied_address_and_wrong_asset_bytes() {
  let ada = ada_asset()
  let usdm = usdm_asset()
  let fake_usdm = Asset { policy: fake_usdm_policy, name: usdm_name }
  let s_base = base_state()
  // Put m_id1 address into denied_addresses -> denied despite being in merchants!
  let s_denied =
    State {
      ..s_base,
      settings: Settings {
        ..s_base.settings,
        denied_addresses: [m_addr1],
      },
    }
  let denied_res =
    eval.evaluate(
      v_id,
      s_denied,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 10000,
        intent: intent1,
      },
      1000,
      2000,
    )
  // Configure USDM balance and rule, then try paying with fake_usdm (same name bytes, wrong policy)
  let vr_u = base_rule(usdm, Some(1000), Some(5000), None, [], [], None)
  let s_u =
    State {
      ..s_base,
      balances: [
        Balance { asset: ada, principal: 100000000, accrued: 0 },
        Balance { asset: usdm, principal: 10000, accrued: 0 },
      ],
      settings: Settings {
        ..s_base.settings,
        vault_rules: [vr_u, ..s_base.settings.vault_rules],
        merchants: [
          Merchant {
            id: m_id1,
            address_data: m_addr1,
            rules: [
              base_rule(ada, Some(5000000), Some(20000000), None, [], [], None),
              vr_u,
            ],
          },
        ],
      },
      grants: [
        Grant {
          id: g_id1,
          key: k_delegate1,
          session_key: None,
          start: 0,
          end: 2000000000000,
          active: True,
          rules: [
            base_rule(ada, Some(5000000), Some(25000000), None, [], [], None),
            vr_u,
          ],
        },
      ],
    }
  let wrong_policy_res =
    eval.evaluate(
      v_id,
      s_u,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: fake_usdm,
        q: 500,
        intent: intent1,
      },
      1000,
      2000,
    )
  let right_usdm_res =
    eval.evaluate(
      v_id,
      s_u,
      Pay { grant: g_id1, merchant: m_id1, asset: usdm, q: 500, intent: intent1 },
      1000,
      2000,
    )
  and {
    denied_res == None,
    wrong_policy_res == None,
    right_usdm_res != None,
  }
}

// ------------------------------- C-WP-02, C-WP-03, C-WP-04, C-INV-05 ---

test c_wp_02_03_04_inv_05_caps_and_plus_one_denied() {
  let ada = ada_asset()
  let s0 =
    State {
      ..base_state(),
      settings: Settings {
        ..base_state().settings,
        fee: Fee { bps: 0, destination: fee_dest, threshold_by_asset: [] },
      },
    }
  // Grant single cap is 5_000_000: 5_000_000 allowed, 5_000_001 denied (WP-04)
  let single_ok =
    eval.evaluate(
      v_id,
      s0,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 5000000,
        intent: intent1,
      },
      1000,
      2000,
    )
  let single_over =
    eval.evaluate(
      v_id,
      s0,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 5000001,
        intent: intent1,
      },
      1000,
      2000,
    )
  // Pre-seed grant lifetime spent to 24_000_000 (total 25_000_000): 1_000_000 ok, 1_000_001 denied (WP-03/INV-05)
  let s_near_total =
    State {
      ..s0,
      counters: [
        Counter {
          scope: scope_grant,
          id: g_id1,
          asset: ada,
          kind: kind_life,
          index: 0,
          spent: 24000000,
          count: 5,
        },
      ],
    }
  let total_exact =
    eval.evaluate(
      v_id,
      s_near_total,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 1000000,
        intent: intent1,
      },
      1000,
      2000,
    )
  let total_plus_one =
    eval.evaluate(
      v_id,
      s_near_total,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 1000001,
        intent: intent1,
      },
      1000,
      2000,
    )
  // Paused vault blocks Pay (WP-02)
  let paused_deny =
    eval.evaluate(
      v_id,
      State { ..s0, paused: True },
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 1000,
        intent: intent1,
      },
      1000,
      2000,
    )
  and {
    single_ok != None,
    single_over == None,
    total_exact != None,
    total_plus_one == None,
    paused_deny == None,
  }
}

// ----------------------- C-WP-06, C-WP-07, C-INV-03, C-INV-04, C-INV-09 ---

test c_wp_06_configure_preserves_counters_freezes_windows_and_tombstones() {
  let ada = ada_asset()
  let s0 = base_state()
  expect Some(s1) =
    eval.evaluate(
      v_id,
      s0,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 4000000,
        intent: intent1,
      },
      1000,
      2000,
    )
  // Rotate grant key & reduce total below spent -> allowed, saturates remaining at 0, counters preserved!
  let reduced_gr =
    base_rule(ada, Some(5000000), Some(1000000), Some(10), [], [], None)
  let rotated_grant =
    Grant {
      id: g_id1,
      key: k_delegate2,
      session_key: None,
      start: 0,
      end: 2000000000000,
      active: True,
      rules: [reduced_gr],
    }
  expect Some(s2) =
    eval.evaluate(
      v_id,
      s1,
      Configure { settings: s1.settings, grants: [rotated_grant], paused: False },
      3000,
      4000,
    )
  // Now available_for is 0 (saturation at 0!) and Pay fails
  let avail = eval.available_for(v_id, s2, g_id1, m_id1, ada, 5000, 6000)
  let pay_after_reduce =
    eval.evaluate(
      v_id,
      s2,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 1, intent: intent1 },
      5000,
      6000,
    )
  // Revoke (tombstone) g_id1 -> cannot reactivate or replace slot id!
  let revoked_g = Grant { ..rotated_grant, active: False }
  expect Some(s3) =
    eval.evaluate(
      v_id,
      s2,
      Configure { settings: s2.settings, grants: [revoked_g], paused: False },
      5000,
      6000,
    )
  let reactivate_fail =
    eval.evaluate(
      v_id,
      s3,
      Configure { settings: s3.settings, grants: [rotated_grant], paused: False },
      6000,
      7000,
    )
  let reuse_slot_fail =
    eval.evaluate(
      v_id,
      s3,
      Configure {
        settings: s3.settings,
        grants: [Grant { ..rotated_grant, id: g_id2 }],
        paused: False,
      },
      6000,
      7000,
    )
  // Fund & Rotate preserve counters & version rules
  expect Some(s4) =
    eval.evaluate(v_id, s3, Fund { asset: ada, q: 5000000 }, 6000, 7000)
  expect Some(s5) =
    eval.evaluate(
      v_id,
      s4,
      Rotate {
        owners: Owners { threshold: 1, keys: [k_owner2] },
        recovery: s4.recovery,
      },
      7000,
      8000,
    )
  and {
    s2.version == s1.version + 1,
    s2.counters == s1.counters,
    avail == Some(0),
    pay_after_reduce == None,
    reactivate_fail == None,
    reuse_slot_fail == None,
    s4.counters == s1.counters,
    s5.counters == s1.counters,
    s5.version == s4.version + 1,
  }
}

test c_wp_07_and_c_inv_09_expired_grant_and_session() {
  let ada = ada_asset()
  let s0 = base_state()
  let session_grant =
    Grant {
      id: g_id1,
      key: k_delegate1,
      session_key: Some(k_session1),
      start: 10000,
      end: 50000,
      active: True,
      rules: [
        base_rule(ada, Some(5000000), Some(25000000), None, [], [], None),
      ],
    }
  let s = State { ..s0, grants: [session_grant] }
  // [10000, 50000) allowed when both delegate and session sign
  let ok_eval =
    eval.evaluate(
      v_id,
      s,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 1000, intent: intent1 },
      10000,
      50000,
    )
  // [10000, 50001) expired by 1 ms -> denied (INV-09 / WP-07)
  let expired_eval =
    eval.evaluate(
      v_id,
      s,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 1000, intent: intent1 },
      10000,
      50001,
    )
  // Before grant start -> denied
  let before_start =
    eval.evaluate(
      v_id,
      s,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 1000, intent: intent1 },
      9999,
      20000,
    )
  // Authority check requires BOTH k_delegate1 and k_session1
  let act =
    Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 1000, intent: intent1 }
  and {
    ok_eval != None,
    expired_eval == None,
    before_start == None,
    eval.verify_authority(s, act, [k_delegate1, k_session1]),
    !eval.verify_authority(s, act, [k_delegate1]),
    !eval.verify_authority(s, act, [k_session1]),
  }
}

test c_inv_03_reject_missing_policy() {
  let ada = ada_asset()
  let s0 = base_state()
  let no_vault_rule =
    State {
      ..s0,
      settings: Settings { ..s0.settings, vault_rules: [] },
    }
  let no_grant = State { ..s0, grants: [] }
  let no_grant_single =
    State {
      ..s0,
      grants: [
        Grant {
          id: g_id1,
          key: k_delegate1,
          session_key: None,
          start: 0,
          end: 2000000000000,
          active: True,
          rules: [base_rule(ada, None, Some(25000000), None, [], [], None)],
        },
      ],
    }
  let act =
    Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 1000, intent: intent1 }
  let unknown_merchant_act =
    Pay {
      grant: g_id1,
      merchant: #"9999999999999999999999999999999999999999999999999999999999999999",
      asset: ada,
      q: 1000,
      intent: intent1,
    }
  and {
    eval.evaluate(v_id, no_vault_rule, act, 1000, 2000) == None,
    eval.evaluate(v_id, no_grant, act, 1000, 2000) == None,
    eval.evaluate(v_id, no_grant_single, act, 1000, 2000) == None,
    eval.evaluate(v_id, s0, unknown_merchant_act, 1000, 2000) == None,
  }
}

test c_inv_04_and_c_wp_14_continuation_and_approval() {
  let ada = ada_asset()
  let vr_app =
    base_rule(ada, Some(10000000), Some(50000000), None, [], [], Some(1000000))
  let s0 =
    State {
      ..base_state(),
      settings: Settings { ..base_state().settings, vault_rules: [vr_app] },
    }
  let act_high =
    Pay {
      grant: g_id1,
      merchant: m_id1,
      asset: ada,
      q: 2000000,
      intent: intent1,
    }
  expect Some(s1) = eval.evaluate(v_id, s0, act_high, 1000, 2000)
  let env =
    Envelope {
      ref: dummy_ref(),
      version: s0.version,
      nonce: s0.nonce,
      reserve_increase: 0,
      action: act_high,
    }
  // Delegate alone cannot satisfy approval_above (requires 2 approvalOwners)
  let no_approval =
    eval.validate_continuation(v_id, s0, env, s1, 1000, 2000, [k_delegate1])
  let one_approval =
    eval.validate_continuation(
      v_id,
      s0,
      env,
      s1,
      1000,
      2000,
      [k_delegate1, k_app1],
    )
  let two_approvals =
    eval.validate_continuation(
      v_id,
      s0,
      env,
      s1,
      1000,
      2000,
      [k_delegate1, k_app1, k_app2],
    )
  // Stale nonce rejected (INV-04)
  let stale_nonce =
    eval.validate_continuation(
      v_id,
      s0,
      Envelope { ..env, nonce: 99 },
      s1,
      1000,
      2000,
      [k_delegate1, k_app1, k_app2],
    )
  // Tampered counter rewrite rejected (INV-04)
  let tampered_next = State { ..s1, counters: [] }
  let counter_rewrite =
    eval.validate_continuation(
      v_id,
      s0,
      env,
      tampered_next,
      1000,
      2000,
      [k_delegate1, k_app1, k_app2],
    )
  // Delegate cannot authorize Configure (WP-06)
  let cfg_act =
    Configure { settings: s0.settings, grants: s0.grants, paused: True }
  let delegate_cfg = eval.verify_authority(s0, cfg_act, [k_delegate1])
  and {
    eval.requires_approval(s0, act_high) == Some(True),
    !no_approval,
    !one_approval,
    two_approvals,
    !stale_nonce,
    !counter_rewrite,
    !delegate_cfg,
  }
}

test recovery_start_cancel_finish_and_sweep_allocate() {
  let ada = ada_asset()
  let s0 = base_state()
  // Start recovery with new_owners
  let new_owners = Owners { threshold: 1, keys: [k_owner3] }
  expect Some(s_pending) =
    eval.evaluate(v_id, s0, Start { new_owners }, 1000, 2000)
  // Pay blocked during pending recovery
  let pay_frozen =
    eval.evaluate(
      v_id,
      s_pending,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 1000, intent: intent1 },
      3000,
      4000,
    )
  // Finish before 7-day delay (2000 + 604800000 = 604802000) rejected
  let finish_early =
    eval.evaluate(v_id, s_pending, Finish, 604801999, 604802999)
  // Finish at exact delay succeeds and deactivates old grants
  expect Some(s_finished) =
    eval.evaluate(v_id, s_pending, Finish, 604802000, 604803000)
  // Cancel path works before finish
  expect Some(s_cancelled) =
    eval.evaluate(v_id, s_pending, Cancel, 5000, 6000)
  // Allocate & Sweep & Close
  expect Some(s_paid) =
    eval.evaluate(
      v_id,
      s_cancelled,
      Pay {
        grant: g_id1,
        merchant: m_id1,
        asset: ada,
        q: 4000000,
        intent: intent1,
      },
      10000,
      20000,
    )
  // accrued = 10000 >= threshold 10000 -> Sweep succeeds!
  expect Some(s_swept) =
    eval.evaluate(v_id, s_paid, Sweep { asset: ada }, 21000, 22000)
  expect Some(b_swept) = eval.find_balance(s_swept.balances, ada)
  expect Some(s_alloc) =
    eval.evaluate(
      v_id,
      s_swept,
      Allocate {
        target_address: m_addr1,
        datum_hash: datum_hash1,
        asset: ada,
        q: 1000000,
      },
      23000,
      24000,
    )
  expect Some(b_alloc) = eval.find_balance(s_alloc.balances, ada)
  expect Some(s_closed) = eval.evaluate(v_id, s_alloc, Close, 25000, 26000)
  expect Some(b_closed) = eval.find_balance(s_closed.balances, ada)
  and {
    s_pending.paused,
    pay_frozen == None,
    finish_early == None,
    s_finished.owners == new_owners,
    list.all(s_finished.grants, fn(g) { !g.active }),
    s_cancelled.pending == None,
    !s_cancelled.paused,
    b_swept.accrued == 0,
    b_alloc.principal == 100000000 - 4010000 - 1000000,
    s_closed.reserve == 0,
    b_closed.principal == 0,
  }
}

test create_withdraw_and_max_uint_bounds() {
  let ada = ada_asset()
  let s0 = State { ..base_state(), version: 0, nonce: 0 }
  expect Some(s_created) = eval.evaluate(v_id, s0, Create, 1000, 2000)
  let bad_create_nonce =
    eval.evaluate(v_id, State { ..s0, nonce: 1 }, Create, 1000, 2000)
  let bad_create_accrued =
    eval.evaluate(
      v_id,
      State {
        ..s0,
        balances: [Balance { asset: ada, principal: 100000000, accrued: 1 }],
      },
      Create,
      1000,
      2000,
    )
  expect Some(s_wd) =
    eval.evaluate(
      v_id,
      s_created,
      Withdraw { asset: ada, q: 25000000 },
      2000,
      3000,
    )
  expect Some(b_wd) = eval.find_balance(s_wd.balances, ada)
  let wd_overdraft =
    eval.evaluate(
      v_id,
      s_wd,
      Withdraw { asset: ada, q: 75000001 },
      3000,
      4000,
    )
  let fund_overflow =
    eval.evaluate(
      v_id,
      State {
        ..s0,
        balances: [Balance { asset: ada, principal: max_uint, accrued: 0 }],
      },
      Fund { asset: ada, q: 1 },
      1000,
      2000,
    )
  and {
    s_created == s0,
    bad_create_nonce == None,
    bad_create_accrued == None,
    s_wd.nonce == 1,
    b_wd.principal == 75000000,
    b_wd.accrued == 0,
    wd_overdraft == None,
    fund_overflow == None,
  }
}

test m04b_effective_ceilings_and_approval_above_boundary() {
  let ada = ada_asset()
  let base = base_state()
  let vr =
    Rule {
      ..base_rule(ada, Some(10000000), Some(50000000), None, [], [], Some(5000000)),
      max_network_fee: 3000000,
      max_attachment: 2500000,
      max_collateral: 6000000,
    }
  let gr =
    Rule {
      ..base_rule(ada, Some(5000000), Some(25000000), None, [], [], Some(2005000)),
      max_network_fee: 1500000,
      max_attachment: 2000000,
      max_collateral: 5000000,
    }
  let mr =
    Rule {
      ..base_rule(ada, Some(5000000), Some(20000000), None, [], [], Some(4000000)),
      max_network_fee: 2000000,
      max_attachment: 1200000,
      max_collateral: 3500000,
    }
  let s =
    State {
      ..base,
      settings: Settings {
        ..base.settings,
        vault_rules: [vr],
        merchants: [Merchant { id: m_id1, address_data: m_addr1, rules: [mr] }],
      },
      grants: [
        Grant {
          id: g_id1,
          key: k_delegate1,
          session_key: Some(k_session1),
          start: 0,
          end: 2000000000000,
          active: True,
          rules: [gr],
        },
      ],
    }
  // Effective ceilings take min across all three scopes
  let ceil_ok =
    eval.effective_ceilings(s, g_id1, m_id1, ada) == Some(
      (1500000, 1200000, 3500000, Some(2005000)),
    )
  // Exact approval_above (q=2000000 -> fee=5000 -> debit=2005000 <= 2005000) needs only delegate + session
  let act_eq =
    Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 2000000, intent: intent1 }
  // 1 unit above threshold (q=2000001 -> debit=2005001 > 2005000) requires 2-of-2 approval_owners
  let act_gt =
    Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 2000001, intent: intent1 }
  and {
    ceil_ok,
    eval.requires_approval(s, act_eq) == Some(False),
    eval.verify_authority(s, act_eq, [k_delegate1, k_session1]),
    eval.requires_approval(s, act_gt) == Some(True),
    !eval.verify_authority(s, act_gt, [k_delegate1, k_session1]),
    !eval.verify_authority(s, act_gt, [k_delegate1, k_session1, k_app1]),
    eval.verify_authority(s, act_gt, [k_delegate1, k_session1, k_app1, k_app2]),
  }
}

test m04b_window_reduction_saturation_and_rollover() {
  let ada = ada_asset()
  let base = base_state()
  let day_w =
    Window {
      kind: kind_day,
      anchor_ms: 0,
      length_ms: day_ms,
      cap: Some(5000000),
      count: Some(5),
    }
  let s0 =
    State {
      ..base,
      settings: Settings {
        ..base.settings,
        fee: Fee { bps: 0, destination: fee_dest, threshold_by_asset: [] },
        vault_rules: [
          base_rule(ada, Some(5000000), Some(20000000), None, [day_w], [], None),
        ],
      },
    }
  // Spend 3_000_000 on day 19783 (2024-03-01)
  expect Some(s1) =
    eval.evaluate(
      v_id,
      s0,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 3000000, intent: intent1 },
      1709251200000,
      1709251260000,
    )
  // Owner shrinks daily cap to 2_000_000 while keeping anchor and length frozen
  let shrunk_w =
    Window {
      kind: kind_day,
      anchor_ms: 0,
      length_ms: day_ms,
      cap: Some(2000000),
      count: Some(5),
    }
  let shrunk_settings =
    Settings {
      ..s1.settings,
      vault_rules: [
        base_rule(ada, Some(5000000), Some(20000000), None, [shrunk_w], [], None),
      ],
    }
  expect Some(s2) =
    eval.evaluate(
      v_id,
      s1,
      Configure { settings: shrunk_settings, grants: s1.grants, paused: False },
      1709251300000,
      1709251360000,
    )
  // Same day saturates remaining capacity at 0 and denies even q=1
  let same_day_avail =
    eval.available_for(v_id, s2, g_id1, m_id1, ada, 1709251400000, 1709251460000)
  let same_day_pay =
    eval.evaluate(
      v_id,
      s2,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 1, intent: intent1 },
      1709251400000,
      1709251460000,
    )
  // Next day (2024-03-02) resets daily counter lazily to 0 and allows up to new 2_000_000 cap
  let next_day_avail =
    eval.available_for(v_id, s2, g_id1, m_id1, ada, 1709337600000, 1709337660000)
  expect Some(s3) =
    eval.evaluate(
      v_id,
      s2,
      Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 2000000, intent: intent1 },
      1709337600000,
      1709337660000,
    )
  expect Some(c_day) =
    eval.find_counter(s3.counters, scope_vault, v_id, ada, kind_day)
  and {
    s2.counters == s1.counters,
    same_day_avail == Some(0),
    same_day_pay == None,
    next_day_avail == Some(2000000),
    c_day.spent == 2000000,
    c_day.count == 1,
  }
}

test m04b_worst_admission_60_counters_eval_and_sort() {
  let ada = ada_asset()
  let usdm = usdm_asset()
  let windows =
    [
      Window { kind: kind_day, anchor_ms: 0, length_ms: day_ms, cap: Some(5000000), count: Some(10) },
      Window { kind: kind_week, anchor_ms: 0, length_ms: week_ms, cap: Some(20000000), count: Some(20) },
      Window { kind: kind_month, anchor_ms: 0, length_ms: 0, cap: Some(50000000), count: Some(50) },
      Window { kind: kind_custom, anchor_ms: 1700000000000, length_ms: 380000000, cap: Some(15000000), count: Some(15) },
    ]
  let hours =
    [
      HourSpan { start: 0, end: 6 },
      HourSpan { start: 8, end: 12 },
      HourSpan { start: 13, end: 18 },
      HourSpan { start: 19, end: 24 },
    ]
  let rules =
    [
      base_rule(ada, Some(4000000), Some(80000000), Some(80), windows, hours, Some(5000000)),
      base_rule(usdm, Some(4000000), Some(80000000), Some(80), windows, hours, Some(5000000)),
    ]
  let base = base_state()
  let s0 =
    State {
      ..base,
      balances: [
        Balance { asset: ada, principal: 100000000, accrued: 0 },
        Balance { asset: usdm, principal: 50000000, accrued: 0 },
      ],
      settings: Settings {
        ..base.settings,
        vault_rules: rules,
        merchants: [
          Merchant { id: m_id1, address_data: m_addr1, rules: rules },
          Merchant { id: m_id2, address_data: m_addr2, rules: rules },
          Merchant { id: m_id3, address_data: m_addr3, rules: rules },
        ],
      },
      grants: [
        Grant {
          id: g_id1,
          key: k_delegate1,
          session_key: Some(k_session1),
          start: 1700000000000,
          end: 1800000000000,
          active: True,
          rules: rules,
        },
        Grant {
          id: g_id2,
          key: k_delegate2,
          session_key: None,
          start: 1700000000000,
          end: 1800000000000,
          active: True,
          rules: rules,
        },
      ],
    }
  let lo = 1709251200000
  let hi = 1709251260000
  // Exercise all 2 grants x 3 merchants x 2 assets to populate all 60 counter slots
  expect Some(s1) = eval.evaluate(v_id, s0, Pay { grant: g_id1, merchant: m_id1, asset: ada, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s2) = eval.evaluate(v_id, s1, Pay { grant: g_id1, merchant: m_id1, asset: usdm, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s3) = eval.evaluate(v_id, s2, Pay { grant: g_id1, merchant: m_id2, asset: ada, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s4) = eval.evaluate(v_id, s3, Pay { grant: g_id1, merchant: m_id2, asset: usdm, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s5) = eval.evaluate(v_id, s4, Pay { grant: g_id1, merchant: m_id3, asset: ada, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s6) = eval.evaluate(v_id, s5, Pay { grant: g_id1, merchant: m_id3, asset: usdm, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s7) = eval.evaluate(v_id, s6, Pay { grant: g_id2, merchant: m_id1, asset: ada, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s8) = eval.evaluate(v_id, s7, Pay { grant: g_id2, merchant: m_id1, asset: usdm, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s9) = eval.evaluate(v_id, s8, Pay { grant: g_id2, merchant: m_id2, asset: ada, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s10) = eval.evaluate(v_id, s9, Pay { grant: g_id2, merchant: m_id2, asset: usdm, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s11) = eval.evaluate(v_id, s10, Pay { grant: g_id2, merchant: m_id3, asset: ada, q: 100000, intent: intent1 }, lo, hi)
  expect Some(s12) = eval.evaluate(v_id, s11, Pay { grant: g_id2, merchant: m_id3, asset: usdm, q: 100000, intent: intent1 }, lo, hi)
  expect Some(c_vault_ada) = eval.find_counter(s12.counters, scope_vault, v_id, ada, kind_life)
  expect Some(c_g1_usdm) = eval.find_counter(s12.counters, scope_grant, g_id1, usdm, kind_day)
  expect Some(c_m3_ada) = eval.find_counter(s12.counters, scope_merchant, m_id3, ada, kind_month)
  and {
    list.length(s12.counters) == 60,
    s12.counters == eval.sort_counters(s12.counters),
    c_vault_ada.count == 6,
    c_g1_usdm.count == 3,
    c_m3_ada.count == 2,
  }
}

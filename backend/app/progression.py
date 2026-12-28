"""Progression math: pure functions that turn a prescription into a target load.

All weights are kg. Loads are rounded to the profile's plate step.
"""

from __future__ import annotations

from .config import E1RM_MAX_REPS


def round_step(weight_kg: float, step_kg: float) -> float:
    if step_kg <= 0:
        return round(weight_kg, 2)
    return round(round(weight_kg / step_kg) * step_kg, 2)


def rep_label(rep_min: int, rep_max: int | None, amrap: bool = False) -> str:
    label = f"{rep_min}-{rep_max}" if rep_max and rep_max != rep_min else str(rep_min)
    return f"{label}+" if amrap else label


def load_for(e1rm_kg: float, reps: int, rir: float) -> float | None:
    """Weight for `reps` with `rir` reps in reserve, inverting Brzycki on reps + RIR."""
    effective = reps + rir
    if e1rm_kg <= 0 or reps < 1 or effective > E1RM_MAX_REPS + 3 or effective >= 37:
        return None
    return e1rm_kg * (37 - effective) / 36


def rir_for_rpe(rpe: float) -> float:
    return max(0.0, 10.0 - rpe)


def effort_target(
    e1rm_kg: float | None, reps: int, step_kg: float, *, rpe: float | None = None, rir: float | None = None,
) -> float | None:
    if e1rm_kg is None:
        return None
    reserve = rir if rir is not None else rir_for_rpe(rpe if rpe is not None else 10)
    w = load_for(e1rm_kg, reps, reserve)
    return round_step(w, step_kg) if w else None


def pct_target(tm_kg: float | None, pct: float, step_kg: float) -> float | None:
    return round_step(tm_kg * pct, step_kg) if tm_kg else None


def _working_load(last: list[tuple[float, int]]) -> float | None:
    return max((w for w, _ in last), default=None)


def _all_hit(last: list[tuple[float, int]], sets_count: int, reps: int) -> bool:
    """`sets_count` sets at the working load reached `reps`."""
    load = _working_load(last)
    top = [r for w, r in last if w == load]
    return len(top) >= sets_count and all(r >= reps for r in top[:sets_count])


def linear(last: list[tuple[float, int]], sets_count: int, rep_min: int, increment_kg: float,
           step_kg: float) -> tuple[float | None, str]:
    """`last`: (weight, reps) of the previous session's working sets for this exercise."""
    load = _working_load(last)
    if load is None:
        return None, "No history: pick a starting weight"
    if _all_hit(last, sets_count, rep_min):
        return round_step(load + increment_kg, step_kg), f"+{increment_kg:g} kg: all sets hit {rep_min} reps"
    return load, "Repeat: not every set hit the target reps"


DOUBLE_TRIGGERS = ("all", "first", "total")


def double(last: list[tuple[float, int]], sets_count: int, rep_min: int, rep_max: int,
           increment_kg: float, step_kg: float, trigger: str = "all") -> tuple[float | None, str]:
    """Double progression: same load until reps reach the top of the range, then add weight.

    trigger: 'all'   -> every set reached rep_max
             'first' -> the first set at the working load reached rep_max
             'total' -> reps summed over the sets reached sets_count x rep_max
    """
    load = _working_load(last)
    if load is None:
        return None, "No history: pick a starting weight"
    top = [r for w, r in last if w == load]
    if trigger == "first":
        hit, goal = top[0] >= rep_max, f"{rep_max} on the first set"
    elif trigger == "total":
        total = sets_count * rep_max
        hit, goal = sum(top[:sets_count]) >= total, f"{total} total reps"
    else:
        hit, goal = _all_hit(last, sets_count, rep_max), f"{rep_max} on every set"
    if hit:
        return round_step(load + increment_kg, step_kg), f"+{increment_kg:g} kg: reached {goal}"
    return load, f"Same weight: last {', '.join(map(str, top))}; aim for {goal}"


# nSuns-style: reps on the AMRAP set -> weight added. (min_reps, increment_kg); highest matching tier wins.
DEFAULT_AMRAP_TIERS: tuple[tuple[int, float], ...] = ((0, 0.0), (2, 2.5), (4, 5.0), (6, 7.5))


def amrap_increment(reps: int, tiers: list[tuple[int, float]] | tuple[tuple[int, float], ...]) -> float:
    inc = 0.0
    for min_reps, kg in sorted(tiers):
        if reps >= min_reps:
            inc = kg
    return inc


def amrap_load(load: float | None, amrap_reps: int | None, tiers, step_kg: float) -> tuple[float | None, str]:
    """Next working load from the reps on last session's AMRAP set."""
    if load is None:
        return None, "No history: pick a starting weight"
    if amrap_reps is None:
        return load, "Repeat: no AMRAP set logged last time"
    inc = amrap_increment(amrap_reps, tiers)
    if inc == 0:
        return load, f"Repeat: {amrap_reps} reps on the AMRAP set"
    return round_step(load + inc, step_kg), f"{inc:+g} kg: {amrap_reps} reps on the AMRAP set"


def staged_scheme(stage: dict) -> str:
    reps = f"{stage['reps']}+" if stage.get("amrap") else str(stage["reps"])
    return f"{stage['sets']}×{reps}"


def staged_initial(rule: dict, tm_kg: float | None, step_kg: float) -> float | None:
    """Starting working weight: explicit kg wins over a percentage of the training max."""
    if rule.get("start_weight_kg") is not None:
        return round_step(rule["start_weight_kg"], step_kg)
    pct = rule.get("start_pct_1rm")
    if pct is not None and tm_kg:
        return round_step(tm_kg * pct, step_kg)
    return None


def staged_advance(
    rule: dict,
    stage_idx: int,
    weight_kg: float | None,
    cycle_start_kg: float | None,
    logged: list[tuple[float, int, str | None]],
    *,
    tm_kg: float | None,
    step_kg: float,
) -> tuple[int, float, float, str, str]:
    """Advance a staged progression from the logged working sets.

    Returns (stage_idx, weight_kg, cycle_start_kg, outcome, message). Outcomes:
    progress, stage, reset, deload, repeat, none.
    """
    stages = rule["stages"]
    idx = max(0, min(stage_idx, len(stages) - 1))
    work = [(w, r, t) for w, r, t in logged if t != "dropset"]
    initial = staged_initial(rule, tm_kg, step_kg)
    if not work:
        w = weight_kg if weight_kg is not None else initial
        if w is None:
            return idx, 0.0, 0.0, "none", "No sets logged"
        c = cycle_start_kg if cycle_start_kg is not None else w
        return idx, w, c, "none", "No sets logged"
    load = max(w for w, _, _ in work)
    current = weight_kg if weight_kg is not None else (initial if initial is not None else load)
    cycle_start = cycle_start_kg if cycle_start_kg is not None else current
    stage = stages[idx]
    needed = stage["sets"]
    top = [(r, t) for w, r, t in work if w == load]
    base_hit = len(top) >= needed and sum(r for r, _ in top[:needed]) >= needed * stage["reps"]
    amrap_reps = next((r for r, t in top if t == "amrap"), None)
    target = rule.get("amrap_target_reps")
    deload = rule.get("fail_deload_pct")
    scheme = staged_scheme(stage)
    inc = rule["increment_kg"]

    def keep(outcome: str, msg: str) -> tuple[int, float, float, str, str]:
        return idx, current, cycle_start, outcome, msg

    if target is not None:
        if base_hit and amrap_reps is not None and amrap_reps >= target:
            return idx, round_step(load + inc, step_kg), cycle_start, "progress", (
                f"+{inc:g} kg: {amrap_reps} reps on the AMRAP set reached {target}")
        if not base_hit and deload:
            new_w = round_step(load * (1 - deload), step_kg)
            return idx, new_w, cycle_start, "deload", (
                f"Failed {scheme}: lower {deload * 100:g}% for next session")
        goal = f"{target} reps on the AMRAP set" if base_hit else f"{needed * stage['reps']} total reps"
        return keep("repeat", f"Same weight: aim for {goal}")

    if base_hit:
        return idx, round_step(load + inc, step_kg), cycle_start, "progress", (
            f"+{inc:g} kg: completed {scheme}")
    if deload:
        new_w = round_step(load * (1 - deload), step_kg)
        return idx, new_w, cycle_start, "deload", (
            f"Failed {scheme}: lower {deload * 100:g}% for next session")
    if idx + 1 < len(stages):
        nxt = stages[idx + 1]
        return idx + 1, load, cycle_start, "stage", (
            f"Failed {scheme}: switch to {staged_scheme(nxt)} at {load:g} kg")
    if rule.get("reset", "restart") == "add":
        add = rule.get("reset_add_kg")
        if add is None:
            add = inc
        new_w = round_step(cycle_start + add, step_kg)
        return 0, new_w, new_w, "reset", (
            f"Failed {scheme}: restart at {staged_scheme(stages[0])} with {new_w:g} kg")
    new_w = initial if initial is not None else cycle_start
    return 0, new_w, new_w, "reset", (
        f"Failed {scheme}: restart {staged_scheme(stages[0])} at {new_w:g} kg")

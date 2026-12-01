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

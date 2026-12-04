import Std

set_option autoImplicit false

namespace MutinyGeometry

/-- Parameter used to intersect the segment with the clipping line. -/
def crossingParameter (inside outside : Rat) : Rat := inside / (inside - outside)

/-- Signed line value along an oriented segment. The line equation is affine. -/
def signedAt (inside outside t : Rat) : Rat := inside - t * (inside - outside)

/-- A strict inside-to-outside crossing lies on the line and in the open segment. -/
theorem strictClipCrossing (inside outside : Rat) (hi : 0 < inside) (ho : outside < 0) :
    0 < crossingParameter inside outside ∧ crossingParameter inside outside < 1 ∧
      signedAt inside outside (crossingParameter inside outside) = 0 := by
  have ho' : 0 < -outside := by
    have h := (Rat.lt_iff_sub_pos outside 0).mp ho
    simpa [Rat.sub_eq_add_neg, Rat.zero_add] using h
  have hlt : inside < inside - outside := by
    have h := (Rat.add_lt_add_left (c := inside)).mpr ho'
    simpa [Rat.sub_eq_add_neg, Rat.add_zero] using h
  have hp : 0 < inside - outside := Trans.trans hi hlt
  have hn : inside - outside ≠ 0 := (Rat.ne_of_lt hp).symm
  refine ⟨?_, ?_, ?_⟩
  · unfold crossingParameter
    exact (Rat.lt_div_iff hp).mpr (by simpa [Rat.zero_mul] using hi)
  · unfold crossingParameter
    exact (Rat.div_lt_iff hp).mpr (by simpa [Rat.one_mul] using hlt)
  · unfold signedAt crossingParameter
    rw [Rat.div_mul_cancel hn]
    exact Rat.sub_self

#print axioms strictClipCrossing

end MutinyGeometry

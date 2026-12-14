----------------------------- MODULE DLY1Opening -----------------------------
(* DLY-1: a delayed-egress lock on a single swinging leaf. Pushing the exit
   device through the nuisance interval starts an irreversible delay; when it runs out the lock releases.
   A synthetic generic opening: hardware classes only, no product is cited
   and no real door is described.
   The approved delay is a requirement the authority sets for the project
   (ApprovedTicks), kept apart from the controller's own setting
   (DelayTicks): the model never assumes one equals the other. Neither is a
   code value here: both are inputs, in ticks of 0.5 s.
   STATED: delayLeft counts down the nuisance interval while uncommitted,
   then the controller delay once committed; once started it runs to the end even if the
   device is let go; the local alarm sounds from the start of the delay
   until a manual reset; loss of power or a fire alarm releases the lock,
   and it stays released until a manual reset at the door.
   INFERRED: atomic release when the delay runs out.
   TO MEASURE: release and relatch time, actuating force and travel.
   ResetOnRelease is a fault: the initiating contact also resets, so letting
   go of the device cancels a running delay. *)
EXTENDS Naturals
CONSTANTS DelayTicks, ApprovedTicks, NuisanceTicks, ApprovedNuisanceTicks, ResetOnRelease
ASSUME /\ DelayTicks \in Nat \ {0} /\ ApprovedTicks \in Nat \ {0}
       /\ NuisanceTicks \in Nat /\ ApprovedNuisanceTicks \in Nat
       /\ ResetOnRelease \in BOOLEAN
VARIABLES power, fire, pushing, committed, delayLeft, released, alarm, doorOpen
vars == <<power, fire, pushing, committed, delayLeft, released, alarm, doorOpen>>
(* Locked only while powered and not released. Written without a disjunction,
   so TLC makes one successor per Open, not one per true disjunct. *)
Unlocked == ~(power /\ ~released)
Init == /\ power = TRUE /\ fire = FALSE /\ pushing = FALSE /\ committed = FALSE
        /\ delayLeft = 0 /\ released = FALSE /\ alarm = FALSE /\ doorOpen = FALSE
(* The occupant pushes the device. A powered controller that is not already
   timing or released starts the delay and the alarm. *)
Push == /\ ~pushing /\ ~doorOpen /\ pushing' = TRUE
        /\ IF power /\ ~committed /\ ~released
           THEN /\ committed' = (NuisanceTicks = 0)
                /\ delayLeft' = (IF NuisanceTicks = 0 THEN DelayTicks ELSE NuisanceTicks)
                /\ alarm' = (NuisanceTicks = 0)
           ELSE UNCHANGED <<committed, delayLeft, alarm>>
        /\ UNCHANGED <<power, fire, released, doorOpen>>
LetGo == /\ pushing /\ pushing' = FALSE
         /\ IF ~committed \/ (ResetOnRelease /\ ~released)
            THEN committed' = FALSE /\ delayLeft' = 0 /\ alarm' = FALSE
            ELSE UNCHANGED <<committed, delayLeft, alarm>>
         /\ UNCHANGED <<power, fire, released, doorOpen>>
(* Tick changes phase at the end of the nuisance interval. *)
Tick == /\ power /\ ~released /\ delayLeft > 0
        /\ IF ~committed /\ delayLeft = 1
           THEN committed' = TRUE /\ delayLeft' = DelayTicks /\ alarm' = TRUE /\ released' = FALSE
           ELSE /\ delayLeft' = delayLeft - 1
                /\ released' = (delayLeft = 1)
                /\ UNCHANGED <<committed, alarm>>
        /\ UNCHANGED <<power, fire, pushing, doorOpen>>
Open == /\ ~doorOpen /\ Unlocked /\ doorOpen' = TRUE /\ pushing' = FALSE
        /\ UNCHANGED <<power, fire, committed, delayLeft, released, alarm>>
Close == /\ doorOpen /\ doorOpen' = FALSE
         /\ UNCHANGED <<power, fire, pushing, committed, delayLeft, released, alarm>>
(* Relocking is by hand at the door only, closed, powered, no fire alarm. *)
Reset == /\ released /\ power /\ ~fire /\ ~doorOpen /\ ~pushing
         /\ released' = FALSE /\ committed' = FALSE /\ alarm' = FALSE /\ delayLeft' = 0
         /\ UNCHANGED <<power, fire, pushing, doorOpen>>
PowerLoss == /\ power /\ power' = FALSE /\ released' = TRUE /\ delayLeft' = 0
             /\ UNCHANGED <<fire, pushing, committed, alarm, doorOpen>>
PowerReturn == /\ ~power /\ power' = TRUE
               /\ UNCHANGED <<fire, pushing, committed, delayLeft, released, alarm, doorOpen>>
FireOn == /\ ~fire /\ fire' = TRUE /\ released' = TRUE /\ delayLeft' = 0
          /\ UNCHANGED <<power, pushing, committed, alarm, doorOpen>>
FireOff == /\ fire /\ fire' = FALSE
           /\ UNCHANGED <<power, pushing, committed, delayLeft, released, alarm, doorOpen>>
Next == \/ Push \/ LetGo \/ Tick \/ Open \/ Close \/ Reset
        \/ PowerLoss \/ PowerReturn \/ FireOn \/ FireOff
Spec == Init /\ [][Next]_vars
TypeOK == /\ power \in BOOLEAN /\ fire \in BOOLEAN /\ pushing \in BOOLEAN
          /\ committed \in BOOLEAN /\ released \in BOOLEAN /\ alarm \in BOOLEAN
          /\ doorOpen \in BOOLEAN /\ delayLeft \in 0..(IF committed THEN DelayTicks ELSE NuisanceTicks)
NuisanceBound == (~committed /\ delayLeft > 0) => NuisanceTicks - delayLeft < ApprovedNuisanceTicks
(* The timed duty: a running delay never holds the door past the approved
   time. The time since the delay started is DelayTicks - delayLeft. *)
ReleaseByDeadline == (committed /\ ~Unlocked) => DelayTicks - delayLeft < ApprovedTicks
AlarmWhileCommitted == committed => alarm
FireRelease == fire => Unlocked
(* Checked separately in TLC under the assumption that an enabled clock advances. *)
FairSpec == Spec /\ WF_vars(Tick)
EventuallyReleased == committed ~> released
(* Irreversible: a started delay ends only after the lock has released. *)
IrrevocableOnceCommitted == [][(committed /\ ~released) => committed']_vars
=============================================================================

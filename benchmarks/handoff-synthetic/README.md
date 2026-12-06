# Synthetic native discipline package reopen

Run this on the local C5 verifier from #585, with repository dependencies
installed.

```sh
node --import tsx benchmarks/handoff-synthetic/verify-native-reopen.mts
```

The fixture saves two discipline sheets and one internal cost sheet. Outside
snapshot capture removes one legacy private note and one party-scoped private
note while keeping the public project note. It does not scrub arbitrary
costs. The cost sheet remains in the local working capture and is excluded
from the selected drawing set.

The unmodified native A-901 and S-902 PDFs **fail** the current audience
preflight. It flags their nonblank document Subject and Keywords fields,
which the native renderer writes with revision and snapshot evidence. This
witness pins that result. It does not relax the configured policy.

For this synthetic fixture only, each native page is copied into a fresh
candidate PDF *before* recording its review digest. It independently reopens
both files and checks equality of the decoded page vector streams. Exact
fresh file hashes are separate from the untouched native hashes. This is not
a general PDF sanitizer or a change to the native renderer.

The selected directory contains only two PDFs and a reviewed manifest. The
separate local review pin and rule dictionary stay outside it. A fresh call
to the real CLI reopens the moved directory and reports `verified_not_delivered`.
Replacing the structural PDF with the new model revision, changing the
manifest audience, or putting a true cost page into the inventory is refused.
The successful receipt and all refusals omit the synthetic sensitive markers.

Only this supported synthetic content was checked. The witness does not
authenticate the reviewer, make an audience access grant, deliver or issue
any drawing, or prove that arbitrary secrets can be detected. It leaves the
sample artifacts in a new directory below the system temporary directory.

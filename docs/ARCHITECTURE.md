# Architecture

## Services

```
                         internet
                            |
                    (NodePort :30080)
                            v
                       [ frontend ]
                        /         \
                       v           v
              [ product-catalog ]  [ orders ] --egress-> [ payments ]
                                        |
                                        v
                                   [ postgres ]

              [ rogue ] -- not on any allow-list, used to prove denial
```

- **frontend** - public UI, calls `product-catalog` (GET) and `orders`
  (GET/POST). Only service exposed outside the cluster.
- **product-catalog** - read-only product list. Called by `frontend` and
  `orders`.
- **orders** - accepts orders from `frontend`, looks up price from
  `product-catalog`, calls `payments` to charge, persists to `postgres`.
- **payments** - the sensitive hop. Only `orders` should ever reach it,
- **payments** - the sensitive hop. Only `orders` should ever reach it.
  Mutual authentication (mTLS) can be enabled for this connection, but it
  is optional; the base demo enforces L3/L4/L7 via `CiliumNetworkPolicy`
  and does not require mTLS unless you explicitly layer it on (see the
  `k8s/mtls` examples).
- **postgres** - order data. Only `orders` should ever reach it.
- **rogue** - an unlabeled pod deployed in the same namespace with no
  entry in any allow-list, used purely to demonstrate that Cilium denies
  traffic by default once policies are applied.

## Policy design (`k8s/network-policies/`)

Cilium policies for the same endpoint are **additive** (OR'd together),
so the pattern used here is:

1. **`00-default-deny-ingress.yaml`** - a namespace-wide
   `CiliumNetworkPolicy` with `endpointSelector: {}` and `ingress: []`.
   This denies all ingress to every pod in the namespace unless another
   policy explicitly allows it. It's safe to apply first because nothing
   is reachable either way until the allow-list policies exist too.
2. **Per-service allow-list policies** - each subsequent policy targets
   one `app` label and lists exactly which peers, ports, and (for HTTP
   services) methods/paths are allowed:
   - `product-catalog` accepts GET-only traffic from `frontend` and
     `orders` (L7 HTTP rule - Cilium inserts an Envoy proxy for this
     endpoint specifically because an `http:` rule is present, and drops
     any method/path outside the list even from an otherwise-allowed
     pod).
   - `orders` accepts traffic from `frontend` only, **and** has an
     explicit **egress** allow-list (DNS, `product-catalog`, `payments`,
     `postgres`). Because egress rules are also enforced once any egress
     rule exists for that endpoint, this demonstrates defense in depth:
     even a compromised `orders` pod can't be used to reach anything
     outside that list.
   - `payments` accepts POST `/charge` (and GET `/health`) from `orders`
     only.
   - `postgres` accepts port 5432 from `orders` only.
3. **`rogue-pod.yaml`** - deployed with no matching labels in any allow
   rule, so it is denied everywhere once the policies above are applied,
   even though it's a legitimate pod in the same namespace and same
   cluster.

This progression (apply deny -> apply allows one at a time -> re-test) is
what makes each control demonstrable on its own for the article, rather
than only showing the end state.

## Mutual authentication (`k8s/mtls/`)

Network policy answers "is this connection *allowed*". Mutual
authentication answers a different question: "is this pod *proven* to be
who its label claims it is". A pod can spoof labels or an attacker who
gains code execution inside an allowed pod can reuse its identity for
plain network policy purposes - mTLS closes that gap by requiring a
cryptographic identity check on top of the L3/L4/L7 allow-list.

`cnp-payments-require-mtls.yaml` is the same rule as the plain
`payments-ingress` policy (same `metadata.name`, so applying it replaces
the old one) with one addition:

```yaml
authentication:
  mode: "required"
```

With this in place, Cilium requires both `orders` and `payments` to
authenticate to each other via a SPIFFE certificate before any packet is
allowed through - even if the L3/L4/L7 rule already matches. Identities
are issued by the SPIRE server that Cilium's Helm chart deploys
(`authentication.mutual.spire.enabled=true`), derived automatically from
each pod's Kubernetes ServiceAccount. No certificates are generated,
mounted, or rotated manually, and neither application's code is aware
this is happening - enforcement happens in Cilium's datapath, below the
application layer.

This is why `payments` and `orders` were chosen as the mTLS hop for the
article: it's the one connection in the app that's genuinely
security-sensitive (money movement), so requiring proof of identity in
addition to network-level allow-listing has a real, explainable
motivation rather than being applied uniformly for its own sake.

## Deployment note: chaining / BYONCI mode

If you prefer to install Cilium in chaining (BYONCI) mode rather than
replacing the cluster CNI, use the `infra/values.yaml` file with the
official Helm chart. See the Cilium blog post for BYONCI guidance:

https://cilium.io/blog/2025/07/08/byonci-overlay-install/

The demo and network-policy behavior are identical regardless of the
installation mode; mTLS remains an optional, separate layer on top of
the L3/L4/L7 policies.

"""Exact rational beta-binomial oracle for the campaign forecasting tests."""
from fractions import Fraction
from math import comb, log
from functools import lru_cache
import json
from random import Random


@lru_cache(maxsize=None)
def sequence(k, n):
    # B(k+1/2, n-k+1/2) / B(1/2, 1/2) in integer factorials.
    return Fraction(comb(2*k,k)*comb(2*(n-k),n-k), (4**n)*comb(n,k))


def run(k, n, m, target):
    history = sequence(k, n)
    weights = [comb(m,j) * sequence(k+j, n+m) / history for j in range(m+1)]
    assert sum(weights) == 1
    def quantile(x):
        cumulative = Fraction(0)
        for j,p in enumerate(weights):
            cumulative += p
            if cumulative >= x:
                return j
        raise ValueError("Bad distribution")
    q = [quantile(t) for t in (Fraction(1,20), Fraction(1,2), Fraction(19,20))]
    mean = sum(j*p for j,p in enumerate(weights))
    tail = sum(weights[target:])
    ratio = history * Fraction(n**n, k**k*(n-k)**(n-k))
    print(json.dumps([k,n,m,target,float(mean),float(tail),*q,log(float(ratio))],separators=(",",":")))


seed=Random(27122026)
for n in range(1,19):
    for k in range(n+1):
        for m in range(1,21):
            run(k,n,m,seed.randint(1,m))
for n in [25,60,127,256,500,1000,2048]:
    for k in [0,1,n//2,n-1,n]:
        for m in [3,30,100,250]:
            run(k,n,m,seed.randint(1,m))

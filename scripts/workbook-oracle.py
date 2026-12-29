"""Independent Decimal reference for the optional workbook stress test."""
from decimal import Decimal as D, getcontext, ROUND_FLOOR, ROUND_HALF_EVEN
import json
from random import Random

getcontext().prec = 180
grid = D("1e-12")
seed = Random(20261227)


def emit(op, args, value, rounding=ROUND_HALF_EVEN):
    result = value.quantize(grid, rounding=rounding)
    out = "overflow" if abs(result) >= D("1e20") else format(result.normalize(), "f") if result else "0"
    print(json.dumps([op, [format(a, "f") for a in args], out], separators=(",", ":")))


def pair(k, total):
    s = D(k)
    n = D(total)
    p = s / n
    z = D("1.96")
    half = z * ((p * (1-p) + z*z / (4*n)) / n).sqrt()
    lower = ((p + z*z/(2*n) - half) / (1 + z*z/n)) if k else D(0)
    emit("observedRate", (s,n), p)
    emit("wilsonLower", (s,n), lower, ROUND_FLOOR)
    emit("jeffreysMean", (s,n), (s + D("0.5"))/(n+1))


for n in range(1, 129):
    for k in range(n+1):
        pair(k, n)
for i in range(3000):
    n = seed.randrange(1, 10**20)
    k = [0,1,n-1,n,seed.randrange(n)][i%5]
    pair(k,n)
    a, b, c = (D(seed.randrange(-10**e+1,10**e))*grid for e in (32,14,12))
    emit("expectedValue", (a, abs(c)), a*abs(c))
    emit("add", (a,b,c), a+b+c)
    emit("average", (a,b,c), (a+b+c)/3)
    emit("multiply", (a,b,c), a*b*c)
    if b:
        emit("divide", (a,b), a/b)

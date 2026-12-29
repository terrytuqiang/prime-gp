default rel

global main
extern printf
extern QueryPerformanceCounter
extern QueryPerformanceFrequency
extern GetStdHandle
extern WriteFile

; =============================================================================
; FactorBench v2 - x86-64 pure NASM, U512 (8 limbs) + BMI2 mulx + ADX adcx/adox
; MontCtx layout: n(64B) @0, n0_inv(8B) @64, r2(64B) @72, one_mont(64B) @136, nm1_mont(64B) @200
; =============================================================================
CTX_N         equ 0
CTX_N0INV     equ 64
CTX_R2        equ 72
CTX_ONEM      equ 136
CTX_NM1M      equ 200
CTX_SIZE      equ 264

PT_X          equ 0
PT_Z          equ 64
PT_SIZE       equ 128

POLLARD_M          equ 512
POLLARD_MAX_STEPS  equ 500000000
AUTO_PM1_B1        equ 30000
PM1_DEFAULT_B1     equ 100000
MAX_B1_LIMIT       equ 10000000
SMALL_TRIAL_N      equ 512
PRECLEAN_STEPS     equ 200000
AUTO_POLL_BUDGET   equ 600000

ALGO_AUTO      equ 0
ALGO_POLLARD   equ 1
ALGO_PMINUS1   equ 2
ALGO_ECM       equ 3

MAX_BABY       equ 32768
MAX_GIANT      equ 65536

; Non-leaf prologue: after it RSP == 0 (mod 16).
; [rsp+0..79] reserved for inline macro scratch & C shadow space; locals start at >= 96.
%macro FUNC_PROLOGUE 1
    push rbp
    mov rbp, rsp
    push rbx
    push rsi
    push rdi
    push r12
    push r13
    push r14
    push r15
    sub rsp, (((%1) + 15) & ~15) + 40
%endmacro

%macro FUNC_EPILOGUE 0
    lea rsp, [rbp - 56]
    pop r15
    pop r14
    pop r13
    pop r12
    pop rdi
    pop rsi
    pop rbx
    pop rbp
    ret
%endmacro

%macro COPY64_RSP 2
    movdqu xmm0, [rsp + (%2)]
    movdqu xmm1, [rsp + (%2) + 16]
    movdqu xmm2, [rsp + (%2) + 32]
    movdqu xmm3, [rsp + (%2) + 48]
    movdqu [rsp + (%1)], xmm0
    movdqu [rsp + (%1) + 16], xmm1
    movdqu [rsp + (%1) + 32], xmm2
    movdqu [rsp + (%1) + 48], xmm3
%endmacro

; One step of row accumulation: T_cur/T_next updated with a_i * b[j] using BMI2+ADX.
; Preserves CF for adcx chain and OF for adox chain across steps (mulx touches no flags).
%macro MONT_RSTEP 3
    mulx rcx, rax, %3
    adcx %1, rax
    adox %2, rcx
%endmacro

; Inline 8-limb Montgomery CIOS multiplication.
; MONT_MUL out_mem, a_mem, b_mem, ctx_mem
;   out_mem: [rsp+off] or [rel sym] (no GP regs other than rsp)
;   a_mem:   [rsp+off] or [rel sym] or mem not using rsi/rdi/rbp
;   b_mem:   any memory operand not using rsi
;   ctx_mem: memory operand not using rsi (e.g. [rsp+CTX_OFF] or [rel ecm_ctx])
; Uses [rsp+0..71] scratch. Clobbers ALL GP regs except rsp. Alias-safe (out==a or out==b ok).
; Inputs a,b assumed < n (or < 2n safely fitting bounds); output reduced to [0, n).
%macro MONT_MUL 4
    lea rsi, %3
    lea rdi, %4
    lea rax, %2
    mov [rsp + 0], rax
    xor r8d, r8d
    xor r9d, r9d
    xor r10d, r10d
    xor r11d, r11d
    xor r12d, r12d
    xor r13d, r13d
    xor r14d, r14d
    xor r15d, r15d
%assign %%I 0
%rep 8
    ; multiply row: T += a[I] * b
    mov rax, [rsp + 0]
    mov rdx, [rax + %%I*8]
    xor eax, eax
    mov ebx, eax
    MONT_RSTEP r8,  r9,  [rsi + 0]
    MONT_RSTEP r9,  r10, [rsi + 8]
    MONT_RSTEP r10, r11, [rsi + 16]
    MONT_RSTEP r11, r12, [rsi + 24]
    MONT_RSTEP r12, r13, [rsi + 32]
    MONT_RSTEP r13, r14, [rsi + 40]
    MONT_RSTEP r14, r15, [rsi + 48]
    MONT_RSTEP r15, rbx, [rsi + 56]
    adc rbx, 0
    ; reduction row: u = t0 * n0_inv; T = (T + u*n) >> 64
    mov rdx, r8
    imul rdx, [rdi + CTX_N0INV]
    xor eax, eax
    MONT_RSTEP r8,  r9,  [rdi + 0]
    MONT_RSTEP r9,  r10, [rdi + 8]
    MONT_RSTEP r10, r11, [rdi + 16]
    MONT_RSTEP r11, r12, [rdi + 24]
    MONT_RSTEP r12, r13, [rdi + 32]
    MONT_RSTEP r13, r14, [rdi + 40]
    MONT_RSTEP r14, r15, [rdi + 48]
    MONT_RSTEP r15, rbx, [rdi + 56]
    adc rbx, 0
    mov r8, r9
    mov r9, r10
    mov r10, r11
    mov r11, r12
    mov r12, r13
    mov r13, r14
    mov r14, r15
    mov r15, rbx
%assign %%I %%I+1
%endrep
    ; conditional subtract n if T >= n (branchless)
    mov [rsp + 8],  r8
    mov [rsp + 16], r9
    mov [rsp + 24], r10
    mov [rsp + 32], r11
    mov [rsp + 40], r12
    mov [rsp + 48], r13
    mov [rsp + 56], r14
    mov [rsp + 64], r15
    sub r8,  [rdi + 0]
    sbb r9,  [rdi + 8]
    sbb r10, [rdi + 16]
    sbb r11, [rdi + 24]
    sbb r12, [rdi + 32]
    sbb r13, [rdi + 40]
    sbb r14, [rdi + 48]
    sbb r15, [rdi + 56]
    cmovc r8,  [rsp + 8]
    cmovc r9,  [rsp + 16]
    cmovc r10, [rsp + 24]
    cmovc r11, [rsp + 32]
    cmovc r12, [rsp + 40]
    cmovc r13, [rsp + 48]
    cmovc r14, [rsp + 56]
    cmovc r15, [rsp + 64]
    lea rax, %1
    mov [rax + 0], r8
    mov [rax + 8], r9
    mov [rax + 16], r10
    mov [rax + 24], r11
    mov [rax + 32], r12
    mov [rax + 40], r13
    mov [rax + 48], r14
    mov [rax + 56], r15
%endmacro

; Modular addition a+b mod n for 0<=a,b<n -> result in [0,n). Branchless, alias-safe.
; out_mem: [rsp+off] or [rel sym]; a_mem: no rbx/rsi/rdi; b_mem: no rbx; n_mem: no rbx/rsi.
%macro ADD_MOD 4
    lea rbx, %3
    lea rsi, %4
    lea rdi, %2
    mov r8, [rdi]
    add r8, [rbx]
    mov r9, [rdi + 8]
    adc r9, [rbx + 8]
    mov r10, [rdi + 16]
    adc r10, [rbx + 16]
    mov r11, [rdi + 24]
    adc r11, [rbx + 24]
    mov r12, [rdi + 32]
    adc r12, [rbx + 32]
    mov r13, [rdi + 40]
    adc r13, [rbx + 40]
    mov r14, [rdi + 48]
    adc r14, [rbx + 48]
    mov r15, [rdi + 56]
    adc r15, [rbx + 56]
    lea rcx, %1
    mov [rcx + 0], r8
    mov [rcx + 8], r9
    mov [rcx + 16], r10
    mov [rcx + 24], r11
    mov [rcx + 32], r12
    mov [rcx + 40], r13
    mov [rcx + 48], r14
    mov [rcx + 56], r15
    sub r8, [rsi]
    sbb r9, [rsi + 8]
    sbb r10, [rsi + 16]
    sbb r11, [rsi + 24]
    sbb r12, [rsi + 32]
    sbb r13, [rsi + 40]
    sbb r14, [rsi + 48]
    sbb r15, [rsi + 56]
    cmovc r8, [rcx + 0]
    cmovc r9, [rcx + 8]
    cmovc r10, [rcx + 16]
    cmovc r11, [rcx + 24]
    cmovc r12, [rcx + 32]
    cmovc r13, [rcx + 40]
    cmovc r14, [rcx + 48]
    cmovc r15, [rcx + 56]
    mov [rcx + 0], r8
    mov [rcx + 8], r9
    mov [rcx + 16], r10
    mov [rcx + 24], r11
    mov [rcx + 32], r12
    mov [rcx + 40], r13
    mov [rcx + 48], r14
    mov [rcx + 56], r15
%endmacro

; Modular subtraction (a-b) mod n for 0<=a,b<n -> result in [0,n). Branchless, alias-safe.
; Same operand register restrictions as ADD_MOD.
%macro SUB_MOD 4
    lea rbx, %3
    lea rsi, %4
    lea rdi, %2
    mov r8, [rdi]
    sub r8, [rbx]
    mov r9, [rdi + 8]
    sbb r9, [rbx + 8]
    mov r10, [rdi + 16]
    sbb r10, [rbx + 16]
    mov r11, [rdi + 24]
    sbb r11, [rbx + 24]
    mov r12, [rdi + 32]
    sbb r12, [rbx + 32]
    mov r13, [rdi + 40]
    sbb r13, [rbx + 40]
    mov r14, [rdi + 48]
    sbb r14, [rbx + 48]
    mov r15, [rdi + 56]
    sbb r15, [rbx + 56]
    setc dl
    lea rcx, %1
    mov [rcx + 0], r8
    mov [rcx + 8], r9
    mov [rcx + 16], r10
    mov [rcx + 24], r11
    mov [rcx + 32], r12
    mov [rcx + 40], r13
    mov [rcx + 48], r14
    mov [rcx + 56], r15
    add r8, [rsi]
    adc r9, [rsi + 8]
    adc r10, [rsi + 16]
    adc r11, [rsi + 24]
    adc r12, [rsi + 32]
    adc r13, [rsi + 40]
    adc r14, [rsi + 48]
    adc r15, [rsi + 56]
    test dl, dl
    cmovz r8, [rcx + 0]
    cmovz r9, [rcx + 8]
    cmovz r10, [rcx + 16]
    cmovz r11, [rcx + 24]
    cmovz r12, [rcx + 32]
    cmovz r13, [rcx + 40]
    cmovz r14, [rcx + 48]
    cmovz r15, [rcx + 56]
    mov [rcx + 0], r8
    mov [rcx + 8], r9
    mov [rcx + 16], r10
    mov [rcx + 24], r11
    mov [rcx + 32], r12
    mov [rcx + 40], r13
    mov [rcx + 48], r14
    mov [rcx + 56], r15
%endmacro

; GCD in-place right shift by ctz(buf) (buf != 0). Uses volatile regs only.
%macro GCD_CTZ_SHR 1
    lea r8, [rsp + (%1)]
    mov rax, [r8]
    xor r9d, r9d
    test rax, rax
    jnz %%got_limb
    mov r9d, 1
%%scan:
    mov rax, [r8 + r9*8]
    test rax, rax
    jnz %%got_limb
    inc r9d
    jmp %%scan
%%got_limb:
    tzcnt rcx, rax
    test r9, r9
    jnz %%gen
    mov rax, [r8 + 0]
    mov rdx, [r8 + 8]
    shrd rax, rdx, cl
    mov [r8 + 0], rax
    mov rax, [r8 + 8]
    mov rdx, [r8 + 16]
    shrd rax, rdx, cl
    mov [r8 + 8], rax
    mov rax, [r8 + 16]
    mov rdx, [r8 + 24]
    shrd rax, rdx, cl
    mov [r8 + 16], rax
    mov rax, [r8 + 24]
    mov rdx, [r8 + 32]
    shrd rax, rdx, cl
    mov [r8 + 24], rax
    mov rax, [r8 + 32]
    mov rdx, [r8 + 40]
    shrd rax, rdx, cl
    mov [r8 + 32], rax
    mov rax, [r8 + 40]
    mov rdx, [r8 + 48]
    shrd rax, rdx, cl
    mov [r8 + 40], rax
    mov rax, [r8 + 48]
    mov rdx, [r8 + 56]
    shrd rax, rdx, cl
    mov [r8 + 48], rax
    mov rax, [r8 + 56]
    shr rax, cl
    mov [r8 + 56], rax
    jmp %%done
%%gen:
    mov edx, 8
    sub rdx, r9
    mov r10, r8
    lea r11, [r8 + r9*8]
%%glp:
    cmp edx, 1
    jle %%glast
    mov rax, [r11]
    mov r8, [r11 + 8]
    shrd rax, r8, cl
    mov [r10], rax
    add r11, 8
    add r10, 8
    dec edx
    jmp %%glp
%%glast:
    mov rax, [r11]
    shr rax, cl
    mov [r10], rax
    add r10, 8
%%gz:
    test r9, r9
    jz %%done
    mov qword [r10], 0
    add r10, 8
    dec r9
    jmp %%gz
%%done:
%endmacro

section .data

fmt_s:                  db '%s', 10, 0
str_number_flag:        db '--number', 0
str_number_eq:          db '--number=', 0
str_warmup_flag:        db '--warmup', 0
str_warmup_eq:          db '--warmup=', 0
str_algo_flag:          db '--algo', 0
str_algo_eq:            db '--algo=', 0
str_b1_flag:            db '--b1', 0
str_b1_eq:              db '--b1=', 0
str_b2_flag:            db '--b2', 0
str_b2_eq:              db '--b2=', 0
str_curves_flag:        db '--curves', 0
str_curves_eq:          db '--curves=', 0
str_progress_flag:      db '--progress', 0
str_progress_eq:        db '--progress=', 0

str_auto:               db 'auto', 0
str_pollard:            db 'pollard', 0
str_pminus1:            db 'pminus1', 0
str_ecm:                db 'ecm', 0

err_prefix:             db '{"ok":false,"error":"', 0
err_suffix:             db '"}', 0
err_msg_missing:        db 'missing --number', 0
err_msg_invalid:        db 'invalid decimal number', 0
err_msg_digits:         db 'number exceeds 128 digits', 0
err_msg_small:          db 'N must be >= 2', 0

json_p1:                db '{"ok":true,"language":"asm","number":"', 0
json_digits:            db '","digits":', 0
json_bits:              db ',"bits":', 0
json_factors:           db ',"factors":[', 0
json_comma:             db ',', 0
json_dquote:            db '"', 0
json_after_factors:     db '],"factorCount":', 0
json_kns:               db ',"kernelTimeNs":', 0
json_tns:               db ',"totalTimeNs":', 0
json_warmup:            db ',"warmup":', 0
json_wc:                db ',"warmupChecksum":', 0
json_rhoSteps:          db ',"rhoSteps":', 0
json_rhoAttempts:       db ',"rhoAttempts":', 0
json_gcdCalls:          db ',"gcdCalls":', 0
json_mrTests:           db ',"mrTests":', 0
json_trialDivisions:    db ',"trialDivisions":', 0
json_engine:            db ',"engine":"native-asm-bmi2-adx"', 0
json_algo:              db ',"algo":"', 0
json_algoused:          db '","algoUsed":"', 0
json_optfeat:           db '","optFeatures":"U512 Montgomery CIOS inline + BMI2 mulx + ADX adcx/adox + BMI1 tzcnt","statsExtra":{"pm1Hits":', 0
json_se_pollardFinds:   db ',"pollardFinds":', 0
json_se_ecmCurves:      db ',"ecmCurves":', 0
json_se_ecmStage1Hits:  db ',"ecmStage1Hits":', 0
json_se_ecmStage2Hits:  db ',"ecmStage2Hits":', 0
json_se_maxB1Used:      db ',"maxB1Used":', 0
json_end:               db '}', 0
json_end_obj:           db '}}', 0

%if POLLARD_M = 256
al_used_pollard:        db 'Pollard-Brent (m=256)', 0
%elif POLLARD_M = 512
al_used_pollard:        db 'Pollard-Brent (m=512)', 0
%else
al_used_pollard:        db 'Pollard-Brent (m=1024)', 0
%endif
al_used_pm1:            db 'P-1 Stage1 + Pollard-Brent', 0
al_used_ecm:            db 'ECM Stage1+Stage2 BSGS (graded ladder)', 0
al_used_auto:           db 'Hybrid (P-1 precheck + Pollard-Brent + ECM)', 0
al_used_tbl:            dq al_used_auto, al_used_pollard, al_used_pm1, al_used_ecm
algo_str_tbl:           dq str_auto, str_pollard, str_pminus1, str_ecm

p_pm1_a:                db 'FBPROG {"method":"pm1","b1":', 0
p_pm1_b:                db ',"found":true,"factorDigits":', 0
p_pm1_c:                db ',"found":false}', 10, 0
p_pm1_hit_end:          db '}', 10, 0

p_ecm_a:                db 'FBPROG {"method":"ecm","curves":', 0
p_ecm_b:                db ',"maxCurves":', 0
p_ecm_c:                db ',"b1":', 0
p_ecm_nf:               db ',"found":false,"stage":', 0
p_ecm_hf:               db ',"found":true,"stage":', 0
p_ecm_fd:               db ',"factorDigits":', 0
p_ecm_end:              db '}', 10, 0
u512_one_data:          dq 1, 0, 0, 0, 0, 0, 0, 0

align 8
MR_BASES:
    dq 2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53
    dq 11400714819323198485, 13787848793156543929, 10723151780598845931, 15485907386658061715
    dq 11935478331139676353, 14029467366897019727, 1609587929392839161, 18397679294719823053

wn0: db '914381237002331794658760647846546071436552608006375270884572915730940509961330182589934103424207315403436091796510065351', 0
wn1: db '9354130107811563378256243044704525521207187593897151924060592765680215965531698260238290553326693459323324887206085470429', 0
wn2: db '53228526142573849605997488554126842099620814965808930111992997196230671489781600661175028062336020813595243742240754706517', 0
wn3: db '969815618173257608310202994259610611780166134336344425877637546535032096280494495153929433364360710226088750900874153732733', 0
wn4: db '6099057013951442281645644182519825640636650677260373779398047934490567918131559833172841383811389743864648657920878928946483', 0
wn5: db '72746978579902699950280538836594839785270376503597793143806559113590530433085732427675953345510375057392598354681363231217893', 0
wn6: db '898975845732900109068401077314477924872948856324699876474439276684736598254140333134119643777025402150800279866139803019074213', 0
wn7: db '4225459176268709596971128949016194687108739561075608169237457602975383564648207058910376227151261212232872661316272694282769801', 0
align 8
warmup_ptrs:            dq wn0, wn1, wn2, wn3, wn4, wn5, wn6, wn7

; =============================================================================
section .bss
; =============================================================================
sp_sieve:               resb 8008
small_primes:           resq 520

factors_buf:            resb 1024*64
factors_count:          resq 1
N_val:                  resb 64
norm_num_buf:           resb 160
dec_tmp_buf:            resb 256

st_rhoSteps:            resq 1
st_rhoAttempts:         resq 1
st_gcdCalls:            resq 1
st_mrTests:             resq 1
st_trialDivisions:      resq 1
st_pm1Hits:             resq 1
st_pollardFinds:        resq 1
st_ecmCurves:           resq 1
st_ecmStage1Hits:       resq 1
st_ecmStage2Hits:       resq 1
st_maxB1Used:           resq 1

g_algo_mode:            resq 1
progress_enabled:       resq 1
b1_arg:                 resq 1
b2_arg:                 resq 1
curves_arg:             resq 1
auto_pm1_left:          resq 1
pm1_B1_param:           resq 1

freq:                   resq 1
prog_throttle_ticks:    resq 1
prog_last_qpc:          resq 1
t_total_start:          resq 1
t_kernel_start:         resq 1
buf_cursor:             resq 1
json_pos:               resq 1
warm_checksum:          resq 1

prog_buf:               resb 512
prog_found_v:           resq 1
prog_stage_v:           resq 1
prog_gptr_v:            resq 1

sieve_buf:              resb MAX_B1_LIMIT + 32
pps_buf:                resq 1500000
pps_count:              resq 1
pps_cache_b1:           resq 1

; ECM per-modulus state and curve buffers (.bss shared safely outside recursion)
ecm_ctx:                resb CTX_SIZE
ecm_n:                  resb 64
ecm_a24:                resb 64
ecm_curve_p:            resb PT_SIZE
ecm_suyama_g:           resb 64
ecm_sigma:              resq 1
ecm_last_stage:         resq 1
ecm_param_maxcurves:    resq 1
ecm_work:               resb 1024*64
ecm_work_count:         resq 1

; Baby point arrays indexed 0..m (index 0 unused), Mont-domain then affine bX_aff
bX_arr:                 resb (MAX_BABY + 2)*64
bZ_arr:                 resb (MAX_BABY + 2)*64
bX_aff:                 resb (MAX_BABY + 2)*64
bPrefix:                resb (MAX_BABY + 2)*64

; Giant point arrays indexed by (k - kStart), 0..numG-1
gX_all:                 resb (MAX_GIANT + 2)*64
gZ_all:                 resb (MAX_GIANT + 2)*64
gX_aff:                 resb (MAX_GIANT + 2)*64
gPrefix:                resb (MAX_GIANT + 2)*64

json_buf:               resb 262144

; =============================================================================
section .text
; =============================================================================

; int streq(const char* a=rcx, const char* b=rdx) -> eax (clobbers rax only? uses rcx, rdx too)
streq:
.lp:
    mov al, [rcx]
    cmp al, [rdx]
    jne .ne
    test al, al
    jz .eq
    inc rcx
    inc rdx
    jmp .lp
.ne:
    xor eax, eax
    ret
.eq:
    mov eax, 1
    ret

; int prefix_eq(const char* s=rcx, const char* pre=rdx, uint64 n=r8) -> eax 1/0
prefix_eq:
    test r8, r8
    jz .yes
    mov r9d, 0
.lp:
    mov al, [rcx + r9]
    cmp al, [rdx + r9]
    jne .no
    inc r9
    cmp r9, r8
    jb .lp
.yes:
    mov eax, 1
    ret
.no:
    xor eax, eax
    ret

; uint64 strtoul_u64(const char* s=rcx) -> rax (non-negative decimal, negative '-...' -> 0, cap 1e12)
strtoul_u64:
    xor eax, eax
    cmp byte [rcx], '-'
    je .ret0
.lp:
    movzx edx, byte [rcx]
    cmp edx, '0'
    jb .done
    cmp edx, '9'
    ja .done
    sub edx, '0'
    imul rax, rax, 10
    add rax, rdx
    inc rcx
    cmp rax, 1000000000
    jae .cap
    jmp .lp
.cap:
    mov eax, 1000000000
.done:
    ret
.ret0:
    xor eax, eax
    ret

; uint64 qpc_now() -> rax (raw QPC ticks)
qpc_now:
    sub rsp, 40
    lea rcx, [rsp + 32]
    call QueryPerformanceCounter
    mov rax, [rsp + 32]
    add rsp, 40
    ret

; uint64 ticks_to_ns(uint64 delta=rcx) -> rax
ticks_to_ns:
    mov rax, rcx
    mov ecx, 1000000000
    mul rcx
    div qword [rel freq]
    ret

; void stderr_write(const char* buf=rcx, uint64 len=rdx)
stderr_write:
    push rbx
    push rsi
    sub rsp, 56
    mov rbx, rcx
    mov rsi, rdx
    mov rcx, -12
    call GetStdHandle
    mov rcx, rax
    mov rdx, rbx
    mov r8, rsi
    lea r9, [rsp + 48]
    mov qword [rsp + 32], 0
    call WriteFile
    add rsp, 56
    pop rsi
    pop rbx
    ret

; void buf_append_str(const char* s=rcx) -> appends to [buf_cursor], keeps NUL at cursor
buf_append_str:
    mov r8, [rel buf_cursor]
.lp:
    mov al, [rcx]
    mov [r8], al
    inc rcx
    inc r8
    test al, al
    jnz .lp
    dec r8
    mov [rel buf_cursor], r8
    ret

; void buf_append_u64(uint64 v=rcx) -> appends decimal to [buf_cursor], keeps NUL at cursor
buf_append_u64:
    sub rsp, 56
    mov rax, rcx
    lea r9, [rsp + 48]
    mov r10, r9
    mov r8, 10
.dig:
    xor edx, edx
    div r8
    add dl, '0'
    dec r10
    mov [r10], dl
    test rax, rax
    jnz .dig
    mov r8, [rel buf_cursor]
.cp:
    cmp r10, r9
    jae .done
    mov al, [r10]
    mov [r8], al
    inc r10
    inc r8
    jmp .cp
.done:
    mov byte [r8], 0
    mov [rel buf_cursor], r8
    add rsp, 56
    ret

; uint64 buf_len() -> rax (strlen of buffer at buf_cursor backwards not needed: track length via start)
; Compute length of NUL-terminated string at [rcx] -> rax
strlen_u64:
    xor eax, eax
.lp:
    cmp byte [rcx + rax], 0
    je .done
    inc rax
    jmp .lp
.done:
    ret

; =============================================================================
; U512 basic arithmetic helpers
; =============================================================================

; void u512_copy(uint64* dst=rcx, const uint64* src=rdx) (clobbers rax only)
u512_copy:
    mov rax, [rdx + 0]
    mov [rcx + 0], rax
    mov rax, [rdx + 8]
    mov [rcx + 8], rax
    mov rax, [rdx + 16]
    mov [rcx + 16], rax
    mov rax, [rdx + 24]
    mov [rcx + 24], rax
    mov rax, [rdx + 32]
    mov [rcx + 32], rax
    mov rax, [rdx + 40]
    mov [rcx + 40], rax
    mov rax, [rdx + 48]
    mov [rcx + 48], rax
    mov rax, [rdx + 56]
    mov [rcx + 56], rax
    ret

; int u512_cmp(const U512* a=rcx, const U512* b=rdx) -> eax {-1,0,1} (clobbers rax only)
u512_cmp:
    mov rax, [rcx + 56]
    cmp rax, [rdx + 56]
    jb .less
    ja .gt
    mov rax, [rcx + 48]
    cmp rax, [rdx + 48]
    jb .less
    ja .gt
    mov rax, [rcx + 40]
    cmp rax, [rdx + 40]
    jb .less
    ja .gt
    mov rax, [rcx + 32]
    cmp rax, [rdx + 32]
    jb .less
    ja .gt
    mov rax, [rcx + 24]
    cmp rax, [rdx + 24]
    jb .less
    ja .gt
    mov rax, [rcx + 16]
    cmp rax, [rdx + 16]
    jb .less
    ja .gt
    mov rax, [rcx + 8]
    cmp rax, [rdx + 8]
    jb .less
    ja .gt
    mov rax, [rcx + 0]
    cmp rax, [rdx + 0]
    jb .less
    ja .gt
    xor eax, eax
    ret
.less:
    mov eax, -1
    ret
.gt:
    mov eax, 1
    ret

; int u512_cmp_u64(const U512* a=rcx, uint64 b=rdx) -> eax {-1,0,1} (clobbers rax only)
u512_cmp_u64:
    mov rax, [rcx + 8]
    or rax, [rcx + 16]
    or rax, [rcx + 24]
    or rax, [rcx + 32]
    or rax, [rcx + 40]
    or rax, [rcx + 48]
    or rax, [rcx + 56]
    jnz .gt
    mov rax, [rcx]
    cmp rax, rdx
    jb .less
    ja .gt
    xor eax, eax
    ret
.less:
    mov eax, -1
    ret
.gt:
    mov eax, 1
    ret

; int u512_is_zero(const U512* a=rcx) -> eax 1/0 (clobbers rax)
u512_is_zero:
    mov rax, [rcx]
    or rax, [rcx + 8]
    or rax, [rcx + 16]
    or rax, [rcx + 24]
    or rax, [rcx + 32]
    or rax, [rcx + 40]
    or rax, [rcx + 48]
    or rax, [rcx + 56]
    test rax, rax
    sete al
    movzx eax, al
    ret

; int u512_is_one(const U512* a=rcx) -> eax 1/0 (clobbers rax)
u512_is_one:
    cmp qword [rcx], 1
    jne .no
    mov rax, [rcx + 8]
    or rax, [rcx + 16]
    or rax, [rcx + 24]
    or rax, [rcx + 32]
    or rax, [rcx + 40]
    or rax, [rcx + 48]
    or rax, [rcx + 56]
    test rax, rax
    jnz .no
    mov eax, 1
    ret
.no:
    xor eax, eax
    ret

; void u512_sub(U512* out=rcx, const U512* a=rdx, const U512* b=r8) (clobbers rax only)
u512_sub:
    mov rax, [rdx]
    sub rax, [r8]
    mov [rcx], rax
    mov rax, [rdx + 8]
    sbb rax, [r8 + 8]
    mov [rcx + 8], rax
    mov rax, [rdx + 16]
    sbb rax, [r8 + 16]
    mov [rcx + 16], rax
    mov rax, [rdx + 24]
    sbb rax, [r8 + 24]
    mov [rcx + 24], rax
    mov rax, [rdx + 32]
    sbb rax, [r8 + 32]
    mov [rcx + 32], rax
    mov rax, [rdx + 40]
    sbb rax, [r8 + 40]
    mov [rcx + 40], rax
    mov rax, [rdx + 48]
    sbb rax, [r8 + 48]
    mov [rcx + 48], rax
    mov rax, [rdx + 56]
    sbb rax, [r8 + 56]
    mov [rcx + 56], rax
    ret

; void u512_add_mod(U512* out=rcx, const U512* a=rdx, const U512* b=r8, const U512* n=r9)
u512_add_mod:
    sub rsp, 400
    mov [rsp + 360], rcx
    movdqu xmm0, [rdx]
    movdqu xmm1, [rdx + 16]
    movdqu xmm2, [rdx + 32]
    movdqu xmm3, [rdx + 48]
    movdqu [rsp + 96], xmm0
    movdqu [rsp + 112], xmm1
    movdqu [rsp + 128], xmm2
    movdqu [rsp + 144], xmm3
    movdqu xmm0, [r8]
    movdqu xmm1, [r8 + 16]
    movdqu xmm2, [r8 + 32]
    movdqu xmm3, [r8 + 48]
    movdqu [rsp + 160], xmm0
    movdqu [rsp + 176], xmm1
    movdqu [rsp + 192], xmm2
    movdqu [rsp + 208], xmm3
    movdqu xmm0, [r9]
    movdqu xmm1, [r9 + 16]
    movdqu xmm2, [r9 + 32]
    movdqu xmm3, [r9 + 48]
    movdqu [rsp + 224], xmm0
    movdqu [rsp + 240], xmm1
    movdqu [rsp + 256], xmm2
    movdqu [rsp + 272], xmm3
    ADD_MOD [rsp + 288], [rsp + 96], [rsp + 160], [rsp + 224]
    mov rcx, [rsp + 360]
    movdqu xmm0, [rsp + 288]
    movdqu xmm1, [rsp + 304]
    movdqu xmm2, [rsp + 320]
    movdqu xmm3, [rsp + 336]
    movdqu [rcx], xmm0
    movdqu [rcx + 16], xmm1
    movdqu [rcx + 32], xmm2
    movdqu [rcx + 48], xmm3
    add rsp, 400
    ret

; void u512_sub_mod(U512* out=rcx, const U512* a=rdx, const U512* b=r8, const U512* n=r9)
u512_sub_mod:
    sub rsp, 400
    mov [rsp + 360], rcx
    movdqu xmm0, [rdx]
    movdqu xmm1, [rdx + 16]
    movdqu xmm2, [rdx + 32]
    movdqu xmm3, [rdx + 48]
    movdqu [rsp + 96], xmm0
    movdqu [rsp + 112], xmm1
    movdqu [rsp + 128], xmm2
    movdqu [rsp + 144], xmm3
    movdqu xmm0, [r8]
    movdqu xmm1, [r8 + 16]
    movdqu xmm2, [r8 + 32]
    movdqu xmm3, [r8 + 48]
    movdqu [rsp + 160], xmm0
    movdqu [rsp + 176], xmm1
    movdqu [rsp + 192], xmm2
    movdqu [rsp + 208], xmm3
    movdqu xmm0, [r9]
    movdqu xmm1, [r9 + 16]
    movdqu xmm2, [r9 + 32]
    movdqu xmm3, [r9 + 48]
    movdqu [rsp + 224], xmm0
    movdqu [rsp + 240], xmm1
    movdqu [rsp + 256], xmm2
    movdqu [rsp + 272], xmm3
    SUB_MOD [rsp + 288], [rsp + 96], [rsp + 160], [rsp + 224]
    mov rcx, [rsp + 360]
    movdqu xmm0, [rsp + 288]
    movdqu xmm1, [rsp + 304]
    movdqu xmm2, [rsp + 320]
    movdqu xmm3, [rsp + 336]
    movdqu [rcx], xmm0
    movdqu [rcx + 16], xmm1
    movdqu [rcx + 32], xmm2
    movdqu [rcx + 48], xmm3
    add rsp, 400
    ret

; void u64_mod_n(U512* out=rcx, uint64 v=rdx, const U512* n=r8) -> out = v mod n
u64_mod_n:
    mov rax, [r8 + 8]
    or rax, [r8 + 16]
    or rax, [r8 + 24]
    or rax, [r8 + 32]
    or rax, [r8 + 40]
    or rax, [r8 + 48]
    or rax, [r8 + 56]
    jnz .small_v
    mov r9, [r8]
    cmp rdx, r9
    jb .small_v
    test r9, r9
    jz .small_v
    mov rax, rdx
    xor edx, edx
    div r9
    mov [rcx], rdx
    xor eax, eax
    mov [rcx + 8], rax
    mov [rcx + 16], rax
    mov [rcx + 24], rax
    mov [rcx + 32], rax
    mov [rcx + 40], rax
    mov [rcx + 48], rax
    mov [rcx + 56], rax
    ret
.small_v:
    mov [rcx], rdx
    xor eax, eax
    mov [rcx + 8], rax
    mov [rcx + 16], rax
    mov [rcx + 24], rax
    mov [rcx + 32], rax
    mov [rcx + 40], rax
    mov [rcx + 48], rax
    mov [rcx + 56], rax
    ret

; uint64 u512_div_u64(U512* out=rcx, const U512* src=rdx, uint64 d=r8) -> rax = remainder
u512_div_u64:
    mov r9, rdx
    xor edx, edx
    mov rax, [r9 + 56]
    div r8
    mov [rcx + 56], rax
    mov rax, [r9 + 48]
    div r8
    mov [rcx + 48], rax
    mov rax, [r9 + 40]
    div r8
    mov [rcx + 40], rax
    mov rax, [r9 + 32]
    div r8
    mov [rcx + 32], rax
    mov rax, [r9 + 24]
    div r8
    mov [rcx + 24], rax
    mov rax, [r9 + 16]
    div r8
    mov [rcx + 16], rax
    mov rax, [r9 + 8]
    div r8
    mov [rcx + 8], rax
    mov rax, [r9 + 0]
    div r8
    mov [rcx + 0], rax
    mov rax, rdx
    ret

; unsigned u512_bitlen(const U512* a=rcx) -> eax (0..512) (clobbers rax only)
u512_bitlen:
    mov rax, [rcx + 56]
    test rax, rax
    jnz .bl_56
    mov rax, [rcx + 48]
    test rax, rax
    jnz .bl_48
    mov rax, [rcx + 40]
    test rax, rax
    jnz .bl_40
    mov rax, [rcx + 32]
    test rax, rax
    jnz .bl_32
    mov rax, [rcx + 24]
    test rax, rax
    jnz .bl_24
    mov rax, [rcx + 16]
    test rax, rax
    jnz .bl_16
    mov rax, [rcx + 8]
    test rax, rax
    jnz .bl_8
    mov rax, [rcx]
    test rax, rax
    jz .bl_zero
    bsr rax, rax
    inc eax
    ret
.bl_56:
    bsr rax, rax
    add eax, 449
    ret
.bl_48:
    bsr rax, rax
    add eax, 385
    ret
.bl_40:
    bsr rax, rax
    add eax, 321
    ret
.bl_32:
    bsr rax, rax
    add eax, 257
    ret
.bl_24:
    bsr rax, rax
    add eax, 193
    ret
.bl_16:
    bsr rax, rax
    add eax, 129
    ret
.bl_8:
    bsr rax, rax
    add eax, 65
    ret
.bl_zero:
    xor eax, eax
    ret

; unsigned u512_ctz(const U512* a=rcx) -> eax (0..512)
u512_ctz:
    xor edx, edx
.lp:
    mov rax, [rcx + rdx*8]
    test rax, rax
    jnz .found
    inc edx
    cmp edx, 8
    jb .lp
    mov eax, 512
    ret
.found:
    shl edx, 6
    tzcnt rax, rax
    add eax, edx
    ret

; void u512_shr(U512* out=rcx, const U512* src=rdx, uint32 k=r8d) alias-safe
u512_shr:
    sub rsp, 24
    cmp r8d, 512
    jae .zero_all
    mov r10, rcx
    mov r11d, r8d
    shr r11d, 6
    and r8d, 63
    mov ecx, r8d
    lea r9, [rdx + r11*8]
    mov edx, 8
    sub edx, r11d
    mov [rsp], edx
.lp:
    cmp dword [rsp], 1
    jle .last
    mov rax, [r9]
    mov r8, [r9 + 8]
    shrd rax, r8, cl
    mov [r10], rax
    add r9, 8
    add r10, 8
    dec dword [rsp]
    jmp .lp
.last:
    mov rax, [r9]
    shr rax, cl
    mov [r10], rax
    add r10, 8
.zloop:
    test r11d, r11d
    jz .done
    mov qword [r10], 0
    add r10, 8
    dec r11d
    jmp .zloop
.done:
    add rsp, 24
    ret
.zero_all:
    mov qword [rcx + 0], 0
    mov qword [rcx + 8], 0
    mov qword [rcx + 16], 0
    mov qword [rcx + 24], 0
    mov qword [rcx + 32], 0
    mov qword [rcx + 40], 0
    mov qword [rcx + 48], 0
    mov qword [rcx + 56], 0
    add rsp, 24
    ret

; void u512_shl(U512* out=rcx, const U512* src=rdx, uint32 k=r8d) alias-safe
u512_shl:
    sub rsp, 24
    cmp r8d, 512
    jae .zero_all
    mov [rsp + 8], rcx
    mov r11d, r8d
    shr r11d, 6
    and r8d, 63
    mov eax, 7
    sub eax, r11d
    lea r9, [rdx + rax*8]
    lea r10, [rcx + 56]
    mov edx, 7
    sub edx, r11d
    mov ecx, r8d
.lp:
    test edx, edx
    jz .bottom
    mov rax, [r9]
    mov r8, [r9 - 8]
    shld rax, r8, cl
    mov [r10], rax
    sub r9, 8
    sub r10, 8
    dec edx
    jmp .lp
.bottom:
    mov rax, [r9]
    shl rax, cl
    mov [r10], rax
    mov r10, [rsp + 8]
.zloop:
    test r11d, r11d
    jz .done
    mov qword [r10], 0
    add r10, 8
    dec r11d
    jmp .zloop
.done:
    add rsp, 24
    ret
.zero_all:
    mov qword [rcx + 0], 0
    mov qword [rcx + 8], 0
    mov qword [rcx + 16], 0
    mov qword [rcx + 24], 0
    mov qword [rcx + 32], 0
    mov qword [rcx + 40], 0
    mov qword [rcx + 48], 0
    mov qword [rcx + 56], 0
    add rsp, 24
    ret

; void u512_from_dec(U512* out=rcx, const char* s=rdx)
u512_from_dec:
    mov r9, rdx
    xor eax, eax
    mov [rcx + 0], rax
    mov [rcx + 8], rax
    mov [rcx + 16], rax
    mov [rcx + 24], rax
    mov [rcx + 32], rax
    mov [rcx + 40], rax
    mov [rcx + 48], rax
    mov [rcx + 56], rax
    mov r11, 10
.next_char:
    movzx eax, byte [r9]
    cmp al, '0'
    jb .done
    cmp al, '9'
    ja .done
    sub eax, '0'
    mov r8d, eax
%assign L 0
%rep 8
    mov rax, [rcx + L*8]
    mul r11
    add rax, r8
    adc rdx, 0
    mov [rcx + L*8], rax
    mov r8, rdx
%assign L L+1
%endrep
    inc r9
    jmp .next_char
.done:
    ret

; void u512_div_u512(U512* out=rcx, const U512* a=rdx, const U512* b=r8) -> q = a / b
D_OUT  equ 96
D_Q    equ 112
D_R    equ 176
D_W    equ 240
D_B    equ 304
D_BIT  equ 368
u512_div_u512:
    FUNC_PROLOGUE 400
    mov [rsp + D_OUT], rcx
    mov r13, rdx
    mov r14, r8
    lea rcx, [rsp + D_W]
    mov rdx, r13
    call u512_copy
    lea rcx, [rsp + D_B]
    mov rdx, r14
    call u512_copy
    lea r12, [rsp + D_Q]
    lea r15, [rsp + D_R]
    xor eax, eax
    mov [r12], rax
    mov [r12 + 8], rax
    mov [r12 + 16], rax
    mov [r12 + 24], rax
    mov [r12 + 32], rax
    mov [r12 + 40], rax
    mov [r12 + 48], rax
    mov [r12 + 56], rax
    mov [r15], rax
    mov [r15 + 8], rax
    mov [r15 + 16], rax
    mov [r15 + 24], rax
    mov [r15 + 32], rax
    mov [r15 + 40], rax
    mov [r15 + 48], rax
    mov [r15 + 56], rax
    mov rcx, r13
    call u512_bitlen
    test eax, eax
    jz .done
    dec eax
    mov [rsp + D_BIT], rax
.lp:
    ; CF = bit D_BIT of a (in D_W)
    mov rax, [rsp + D_BIT]
    mov rcx, rax
    shr rcx, 6
    lea r10, [rsp + D_W]
    mov rdx, [r10 + rcx*8]
    bt rdx, rax
    ; shift R left 1 with CF inserted at bit 0
    lea r10, [rsp + D_R]
    rcl qword [r10 + 0], 1
    rcl qword [r10 + 8], 1
    rcl qword [r10 + 16], 1
    rcl qword [r10 + 24], 1
    rcl qword [r10 + 32], 1
    rcl qword [r10 + 40], 1
    rcl qword [r10 + 48], 1
    rcl qword [r10 + 56], 1
    lea r10, [rsp + D_Q]
    shl qword [r10 + 0], 1
    rcl qword [r10 + 8], 1
    rcl qword [r10 + 16], 1
    rcl qword [r10 + 24], 1
    rcl qword [r10 + 32], 1
    rcl qword [r10 + 40], 1
    rcl qword [r10 + 48], 1
    rcl qword [r10 + 56], 1
    lea rcx, [rsp + D_R]
    lea rdx, [rsp + D_B]
    call u512_cmp
    test eax, eax
    js .no_sub
    lea rcx, [rsp + D_R]
    mov rdx, rcx
    lea r8, [rsp + D_B]
    call u512_sub
    or qword [rsp + D_Q], 1
.no_sub:
    dec qword [rsp + D_BIT]
    jns .lp
.done:
    mov rcx, [rsp + D_OUT]
    lea rdx, [rsp + D_Q]
    call u512_copy
    FUNC_EPILOGUE

; void u512_to_dec(const U512* a=rcx, char* out=rdx) -> rax = ptr to NUL terminator
TD_CUR  equ 96
TD_TMP  equ 160
TD_OUT  equ 424
TD_N    equ 432
TD_REM  equ 440
u512_to_dec:
    FUNC_PROLOGUE 480
    mov [rsp + TD_OUT], rdx
    lea r12, [rsp + TD_CUR]
    mov rdx, rcx
    mov rcx, r12
    call u512_copy
    mov qword [rsp + TD_N], 0
.outer:
    lea rcx, [rsp + TD_CUR]
    mov rdx, rcx
    mov r8, 0x8AC7230489E80000
    call u512_div_u64
    mov [rsp + TD_REM], rax
    mov ecx, 19
    mov r9, 10
.dig_lp:
    mov rax, [rsp + TD_REM]
    xor edx, edx
    div r9
    mov [rsp + TD_REM], rax
    add dl, '0'
    mov r8, [rsp + TD_N]
    mov [rsp + r8 + TD_TMP], dl
    inc r8
    mov [rsp + TD_N], r8
    dec ecx
    jnz .dig_lp
    lea rcx, [rsp + TD_CUR]
    call u512_is_zero
    test eax, eax
    jz .outer
.strip:
    mov r8, [rsp + TD_N]
    cmp r8, 1
    jle .rev
    cmp byte [rsp + r8 + TD_TMP - 1], '0'
    jne .rev
    dec r8
    mov [rsp + TD_N], r8
    jmp .strip
.rev:
    mov r9, [rsp + TD_OUT]
    mov r8, [rsp + TD_N]
    xor ecx, ecx
.rev_lp:
    cmp rcx, r8
    jae .rev_done
    mov rax, r8
    sub rax, rcx
    dec rax
    mov dl, [rsp + rax + TD_TMP]
    mov [r9 + rcx], dl
    inc rcx
    jmp .rev_lp
.rev_done:
    mov byte [r9 + r8], 0
    lea rax, [r9 + r8]
    FUNC_EPILOGUE

; =============================================================================
; Montgomery setup, mul wrappers, GCD, modInv, modPow, Miller-Rabin
; =============================================================================

; void mont_mul512(U512* out=rcx, const U512* a=rdx, const U512* b=r8, const MontCtx* ctx=r9)
MM_OUTP equ 96
MM_RES  equ 104
mont_mul512:
    FUNC_PROLOGUE 200
    mov [rsp + MM_OUTP], rcx
    MONT_MUL [rsp + MM_RES], [rdx], [r8], [r9]
    mov rcx, [rsp + MM_OUTP]
    lea rdx, [rsp + MM_RES]
    call u512_copy
    FUNC_EPILOGUE

; void to_mont(U512* out=rcx, const U512* a=rdx, const MontCtx* ctx=r8)
to_mont:
    mov r9, r8
    lea r8, [r9 + CTX_R2]
    jmp mont_mul512

; void from_mont(U512* out=rcx, const U512* a_mont=rdx, const MontCtx* ctx=r8)
from_mont:
    mov r9, r8
    lea r8, [rel u512_one_data]
    jmp mont_mul512

; void mont_init(MontCtx* ctx=rcx, const U512* n=rdx)  (n odd >= 3)
MI_CTXP equ 96
MI_N    equ 104
MI_T    equ 176
MI_CNT  equ 248
MI_TMP  equ 256
mont_init:
    FUNC_PROLOGUE 360
    mov [rsp + MI_CTXP], rcx
    mov r13, rdx
    lea rcx, [rsp + MI_N]
    mov rdx, r13
    call u512_copy
    mov rcx, [rsp + MI_CTXP]
    mov rdx, [rsp + MI_CTXP]
    ; dst = ctx + CTX_N (CTX_N=0) -> rcx already ctx base
    lea rdx, [rsp + MI_N]
    call u512_copy
    ; n0_inv = -n0^{-1} mod 2^64
    mov r8, [rsp + MI_N]
    mov rax, r8
%rep 6
    mov r9, r8
    imul r9, rax
    mov r10, 2
    sub r10, r9
    imul rax, r10
%endrep
    neg rax
    mov rbx, [rsp + MI_CTXP]
    mov [rbx + CTX_N0INV], rax
    ; t = 1 -> double 512 times -> one_mont = 2^512 mod n
    lea r12, [rsp + MI_T]
    mov qword [r12], 1
    xor eax, eax
    mov [r12 + 8], rax
    mov [r12 + 16], rax
    mov [r12 + 24], rax
    mov [r12 + 32], rax
    mov [r12 + 40], rax
    mov [r12 + 48], rax
    mov [r12 + 56], rax
    mov qword [rsp + MI_CNT], 512
.dbl1:
    ADD_MOD [rsp + MI_T], [rsp + MI_T], [rsp + MI_T], [rsp + MI_N]
    dec qword [rsp + MI_CNT]
    jnz .dbl1
    mov rbx, [rsp + MI_CTXP]
    lea rcx, [rbx + CTX_ONEM]
    lea rdx, [rsp + MI_T]
    call u512_copy
    mov qword [rsp + MI_CNT], 512
.dbl2:
    ADD_MOD [rsp + MI_T], [rsp + MI_T], [rsp + MI_T], [rsp + MI_N]
    dec qword [rsp + MI_CNT]
    jnz .dbl2
    mov rbx, [rsp + MI_CTXP]
    lea rcx, [rbx + CTX_R2]
    lea rdx, [rsp + MI_T]
    call u512_copy
    ; nm1_mont = n - one_mont
    lea rcx, [rsp + MI_TMP]
    lea rdx, [rbx + CTX_ONEM]
    call u512_copy
    lea rcx, [rbx + CTX_NM1M]
    lea rdx, [rsp + MI_N]
    lea r8, [rsp + MI_TMP]
    call u512_sub
    FUNC_EPILOGUE

; void u512_gcd(U512* out=rcx, const U512* a=rdx, const U512* b=r8)  Stein binary GCD + tzcnt
G_OUT equ 96
G_A   equ 104
G_B   equ 176
G_S   equ 248
G_TMP equ 264
u512_gcd:
    FUNC_PROLOGUE 384
    mov [rsp + G_OUT], rcx
    mov r12, rdx
    mov r13, r8
    lea rcx, [rsp + G_A]
    mov rdx, r12
    call u512_copy
    lea rcx, [rsp + G_B]
    mov rdx, r13
    call u512_copy
    lea rcx, [rsp + G_A]
    call u512_is_zero
    test eax, eax
    jnz .copy_b
    lea rcx, [rsp + G_B]
    call u512_is_zero
    test eax, eax
    jnz .copy_a
    lea rcx, [rsp + G_A]
    call u512_ctz
    mov r14d, eax
    lea rcx, [rsp + G_B]
    call u512_ctz
    cmp r14d, eax
    jbe .s_use_sa
    mov r14d, eax
.s_use_sa:
    mov [rsp + G_S], r14
    lea rcx, [rsp + G_A]
    call u512_ctz
    mov r8d, eax
    lea rcx, [rsp + G_A]
    mov rdx, rcx
    call u512_shr
    lea rcx, [rsp + G_B]
    call u512_ctz
    mov r8d, eax
    lea rcx, [rsp + G_B]
    mov rdx, rcx
    call u512_shr
.gcd_loop:
    lea r10, [rsp + G_A]
    lea r11, [rsp + G_B]
    mov rax, [r10]
    sub rax, [r11]
    mov [rsp + G_TMP], rax
    mov rax, [r10 + 8]
    sbb rax, [r11 + 8]
    mov [rsp + G_TMP + 8], rax
    mov rax, [r10 + 16]
    sbb rax, [r11 + 16]
    mov [rsp + G_TMP + 16], rax
    mov rax, [r10 + 24]
    sbb rax, [r11 + 24]
    mov [rsp + G_TMP + 24], rax
    mov rax, [r10 + 32]
    sbb rax, [r11 + 32]
    mov [rsp + G_TMP + 32], rax
    mov rax, [r10 + 40]
    sbb rax, [r11 + 40]
    mov [rsp + G_TMP + 40], rax
    mov rax, [r10 + 48]
    sbb rax, [r11 + 48]
    mov [rsp + G_TMP + 48], rax
    mov rax, [r10 + 56]
    sbb rax, [r11 + 56]
    mov [rsp + G_TMP + 56], rax
    setc dl
    mov rax, [rsp + G_TMP]
    or rax, [rsp + G_TMP + 8]
    or rax, [rsp + G_TMP + 16]
    or rax, [rsp + G_TMP + 24]
    or rax, [rsp + G_TMP + 32]
    or rax, [rsp + G_TMP + 40]
    or rax, [rsp + G_TMP + 48]
    or rax, [rsp + G_TMP + 56]
    test rax, rax
    jz .gcd_done
    test dl, dl
    jnz .a_lt_b
    COPY64_RSP G_A, G_TMP
    GCD_CTZ_SHR G_A
    jmp .gcd_loop
.a_lt_b:
    mov rax, [r11]
    sub rax, [r10]
    mov [r11], rax
    mov rax, [r11 + 8]
    sbb rax, [r10 + 8]
    mov [r11 + 8], rax
    mov rax, [r11 + 16]
    sbb rax, [r10 + 16]
    mov [r11 + 16], rax
    mov rax, [r11 + 24]
    sbb rax, [r10 + 24]
    mov [r11 + 24], rax
    mov rax, [r11 + 32]
    sbb rax, [r10 + 32]
    mov [r11 + 32], rax
    mov rax, [r11 + 40]
    sbb rax, [r10 + 40]
    mov [r11 + 40], rax
    mov rax, [r11 + 48]
    sbb rax, [r10 + 48]
    mov [r11 + 48], rax
    mov rax, [r11 + 56]
    sbb rax, [r10 + 56]
    mov [r11 + 56], rax
    GCD_CTZ_SHR G_B
    jmp .gcd_loop
.gcd_done:
    mov rcx, [rsp + G_OUT]
    lea rdx, [rsp + G_B]
    mov r8, [rsp + G_S]
    call u512_shl
    FUNC_EPILOGUE
.copy_b:
    mov rcx, [rsp + G_OUT]
    lea rdx, [rsp + G_B]
    call u512_copy
    FUNC_EPILOGUE
.copy_a:
    mov rcx, [rsp + G_OUT]
    lea rdx, [rsp + G_A]
    call u512_copy
    FUNC_EPILOGUE

; 1-bit logical right shift of U512 at [rsp + off]
%macro SHR1_OFF 1
    shr qword [rsp + (%1) + 56], 1
    rcr qword [rsp + (%1) + 48], 1
    rcr qword [rsp + (%1) + 40], 1
    rcr qword [rsp + (%1) + 32], 1
    rcr qword [rsp + (%1) + 24], 1
    rcr qword [rsp + (%1) + 16], 1
    rcr qword [rsp + (%1) + 8], 1
    rcr qword [rsp + (%1)], 1
%endmacro

; C = C/2 mod m for 0 <= C < m, m odd. Operands numeric stack offsets.
%macro HALVE_MOD_OFF 2
    test byte [rsp + (%1)], 1
    jz %%shr
    mov rax, [rsp + (%1)]
    add rax, [rsp + (%2)]
    mov [rsp + (%1)], rax
    mov rax, [rsp + (%1) + 8]
    adc rax, [rsp + (%2) + 8]
    mov [rsp + (%1) + 8], rax
    mov rax, [rsp + (%1) + 16]
    adc rax, [rsp + (%2) + 16]
    mov [rsp + (%1) + 16], rax
    mov rax, [rsp + (%1) + 24]
    adc rax, [rsp + (%2) + 24]
    mov [rsp + (%1) + 24], rax
    mov rax, [rsp + (%1) + 32]
    adc rax, [rsp + (%2) + 32]
    mov [rsp + (%1) + 32], rax
    mov rax, [rsp + (%1) + 40]
    adc rax, [rsp + (%2) + 40]
    mov [rsp + (%1) + 40], rax
    mov rax, [rsp + (%1) + 48]
    adc rax, [rsp + (%2) + 48]
    mov [rsp + (%1) + 48], rax
    mov rax, [rsp + (%1) + 56]
    adc rax, [rsp + (%2) + 56]
    mov [rsp + (%1) + 56], rax
    %%shr:
    SHR1_OFF %1
%endmacro

; int modInv(U512* out=rcx, const U512* a=rdx, const U512* m=r8) -> eax 1 if invertible else 0
IV_OUT equ 424
IV_U   equ 96
IV_V   equ 160
IV_C1  equ 224
IV_C2  equ 288
IV_M   equ 352
modInv:
    FUNC_PROLOGUE 448
    mov [rsp + IV_OUT], rcx
    mov r12, rdx
    mov r13, r8
    lea rcx, [rsp + IV_U]
    mov rdx, r12
    call u512_copy
    lea rcx, [rsp + IV_V]
    mov rdx, r13
    call u512_copy
    lea rcx, [rsp + IV_M]
    mov rdx, r13
    call u512_copy
    ; C1 = 1, C2 = 0
    lea r12, [rsp + IV_C1]
    mov qword [r12], 1
    xor eax, eax
    mov [r12 + 8], rax
    mov [r12 + 16], rax
    mov [r12 + 24], rax
    mov [r12 + 32], rax
    mov [r12 + 40], rax
    mov [r12 + 48], rax
    mov [r12 + 56], rax
    lea r12, [rsp + IV_C2]
    mov [r12], rax
    mov [r12 + 8], rax
    mov [r12 + 16], rax
    mov [r12 + 24], rax
    mov [r12 + 32], rax
    mov [r12 + 40], rax
    mov [r12 + 48], rax
    mov [r12 + 56], rax
.inv_loop:
    lea rcx, [rsp + IV_U]
    call u512_is_zero
    test eax, eax
    jnz .inv_done
    test byte [rsp + IV_U], 1
    jnz .u_odd
    SHR1_OFF IV_U
    HALVE_MOD_OFF IV_C1, IV_M
    jmp .inv_loop
.u_odd:
    test byte [rsp + IV_V], 1
    jnz .v_odd
    SHR1_OFF IV_V
    HALVE_MOD_OFF IV_C2, IV_M
    jmp .inv_loop
.v_odd:
    lea rcx, [rsp + IV_U]
    lea rdx, [rsp + IV_V]
    call u512_cmp
    test eax, eax
    js .u_lt_v
    lea rcx, [rsp + IV_U]
    mov rdx, rcx
    lea r8, [rsp + IV_V]
    call u512_sub
    SUB_MOD [rsp + IV_C1], [rsp + IV_C1], [rsp + IV_C2], [rsp + IV_M]
    jmp .inv_loop
.u_lt_v:
    lea rcx, [rsp + IV_V]
    mov rdx, rcx
    lea r8, [rsp + IV_U]
    call u512_sub
    SUB_MOD [rsp + IV_C2], [rsp + IV_C2], [rsp + IV_C1], [rsp + IV_M]
    jmp .inv_loop
.inv_done:
    lea rcx, [rsp + IV_V]
    call u512_is_one
    test eax, eax
    jz .inv_fail
    mov rcx, [rsp + IV_OUT]
    lea rdx, [rsp + IV_C2]
    call u512_copy
    mov eax, 1
    FUNC_EPILOGUE
.inv_fail:
    xor eax, eax
    FUNC_EPILOGUE

; void mont_pow_u64(U512* out=rcx, const U512* base_m=rdx, uint64 e=r8, const MontCtx* ctx=r9)
P64_OUTP equ 96
P64_BASE equ 104
P64_RES  equ 176
P64_E    equ 248
P64_BIT  equ 256
P64_CTX  equ 264
mont_pow_u64:
    FUNC_PROLOGUE 320
    mov [rsp + P64_OUTP], rcx
    mov [rsp + P64_E], r8
    mov [rsp + P64_CTX], r9
    lea rcx, [rsp + P64_BASE]
    mov r14, rdx
    mov rdx, r14
    call u512_copy
    cmp qword [rsp + P64_E], 0
    jne .nz
    mov r14, [rsp + P64_CTX]
    mov rcx, [rsp + P64_OUTP]
    lea rdx, [r14 + CTX_ONEM]
    call u512_copy
    FUNC_EPILOGUE
.nz:
    COPY64_RSP P64_RES, P64_BASE
    mov rax, [rsp + P64_E]
    bsr rax, rax
    dec rax
    mov [rsp + P64_BIT], rax
.pow_loop:
    cmp qword [rsp + P64_BIT], 0
    jl .pow_finish
    mov r14, [rsp + P64_CTX]
    MONT_MUL [rsp + P64_RES], [rsp + P64_RES], [rsp + P64_RES], [r14]
    mov rax, [rsp + P64_BIT]
    mov rdx, [rsp + P64_E]
    bt rdx, rax
    jnc .skip_mul
    mov r14, [rsp + P64_CTX]
    MONT_MUL [rsp + P64_RES], [rsp + P64_RES], [rsp + P64_BASE], [r14]
.skip_mul:
    dec qword [rsp + P64_BIT]
    jmp .pow_loop
.pow_finish:
    mov rcx, [rsp + P64_OUTP]
    lea rdx, [rsp + P64_RES]
    call u512_copy
    FUNC_EPILOGUE

; void mont_pow_u512(U512* out=rcx, const U512* base_m=rdx, const U512* exp= r8, const MontCtx* ctx=r9)
P5_OUTP equ 96
P5_BASE equ 104
P5_RES  equ 176
P5_E    equ 248
P5_BIT  equ 312
P5_CTX  equ 320
mont_pow_u512:
    FUNC_PROLOGUE 384
    mov [rsp + P5_OUTP], rcx
    mov [rsp + P5_CTX], r9
    mov r13, rdx
    mov r14, r8
    lea rcx, [rsp + P5_BASE]
    mov rdx, r13
    call u512_copy
    lea rcx, [rsp + P5_E]
    mov rdx, r14
    call u512_copy
    lea rcx, [rsp + P5_E]
    call u512_is_zero
    test eax, eax
    jz .e_nz
    mov r14, [rsp + P5_CTX]
    mov rcx, [rsp + P5_OUTP]
    lea rdx, [r14 + CTX_ONEM]
    call u512_copy
    FUNC_EPILOGUE
.e_nz:
    COPY64_RSP P5_RES, P5_BASE
    lea rcx, [rsp + P5_E]
    call u512_bitlen
    sub eax, 2
    movsxd rax, eax
    mov [rsp + P5_BIT], rax
.pow_loop:
    cmp qword [rsp + P5_BIT], 0
    jl .pow_finish
    mov r14, [rsp + P5_CTX]
    MONT_MUL [rsp + P5_RES], [rsp + P5_RES], [rsp + P5_RES], [r14]
    mov rax, [rsp + P5_BIT]
    mov rcx, rax
    shr rcx, 6
    mov rdx, [rsp + P5_E + rcx*8]
    bt rdx, rax
    jnc .skip_mul
    mov r14, [rsp + P5_CTX]
    MONT_MUL [rsp + P5_RES], [rsp + P5_RES], [rsp + P5_BASE], [r14]
.skip_mul:
    dec qword [rsp + P5_BIT]
    jmp .pow_loop
.pow_finish:
    mov rcx, [rsp + P5_OUTP]
    lea rdx, [rsp + P5_RES]
    call u512_copy
    FUNC_EPILOGUE

; int isPrime(const U512* n=rcx) -> eax 1/0 (24 fixed MR bases, deterministic table <= 2000)
IP_NP   equ 96
IP_CTX  equ 104
IP_NM1  equ 376
IP_D    equ 448
IP_AM   equ 520
IP_X    equ 592
IP_AMOD equ 664
IP_J    equ 736
IP_S    equ 744
IP_BI   equ 752
isPrime:
    FUNC_PROLOGUE 800
    mov [rsp + IP_NP], rcx
    mov edx, 2
    call u512_cmp_u64
    cmp eax, 0
    jl .ip_ret0
    mov rcx, [rsp + IP_NP]
    mov edx, 2000
    call u512_cmp_u64
    cmp eax, 0
    jg .ip_over2000
    mov rcx, [rsp + IP_NP]
    mov rax, [rcx]
    lea rcx, [rel sp_sieve]
    movzx eax, byte [rcx + rax]
    jmp .ip_done
.ip_over2000:
    mov rcx, [rsp + IP_NP]
    test byte [rcx], 1
    jz .ip_ret0
    ; nm1 = n - 1
    mov rax, [rcx]
    sub rax, 1
    mov [rsp + IP_NM1], rax
    mov rax, [rcx + 8]
    sbb rax, 0
    mov [rsp + IP_NM1 + 8], rax
    mov rax, [rcx + 16]
    sbb rax, 0
    mov [rsp + IP_NM1 + 16], rax
    mov rax, [rcx + 24]
    sbb rax, 0
    mov [rsp + IP_NM1 + 24], rax
    mov rax, [rcx + 32]
    sbb rax, 0
    mov [rsp + IP_NM1 + 32], rax
    mov rax, [rcx + 40]
    sbb rax, 0
    mov [rsp + IP_NM1 + 40], rax
    mov rax, [rcx + 48]
    sbb rax, 0
    mov [rsp + IP_NM1 + 48], rax
    mov rax, [rcx + 56]
    sbb rax, 0
    mov [rsp + IP_NM1 + 56], rax
    lea rcx, [rsp + IP_NM1]
    call u512_ctz
    mov [rsp + IP_S], rax
    lea rcx, [rsp + IP_D]
    lea rdx, [rsp + IP_NM1]
    mov r8, [rsp + IP_S]
    call u512_shr
    lea rcx, [rsp + IP_CTX]
    mov rdx, [rsp + IP_NP]
    call mont_init
    mov qword [rsp + IP_BI], 0
.base_loop:
    mov r12, [rsp + IP_BI]
    lea rax, [rel MR_BASES]
    mov rdx, [rax + r12*8]
    lea rcx, [rsp + IP_AMOD]
    lea r8, [rsp + IP_CTX + CTX_N]
    call u64_mod_n
    lea rcx, [rsp + IP_AMOD]
    mov edx, 2
    call u512_cmp_u64
    cmp eax, 0
    jl .next_base
    inc qword [rel st_mrTests]
    lea rcx, [rsp + IP_AM]
    lea rdx, [rsp + IP_AMOD]
    lea r8, [rsp + IP_CTX]
    call to_mont
    lea rcx, [rsp + IP_X]
    lea rdx, [rsp + IP_AM]
    lea r8, [rsp + IP_D]
    lea r9, [rsp + IP_CTX]
    call mont_pow_u512
    lea rcx, [rsp + IP_X]
    lea rdx, [rsp + IP_CTX + CTX_ONEM]
    call u512_cmp
    test eax, eax
    jz .next_base
    lea rcx, [rsp + IP_X]
    lea rdx, [rsp + IP_CTX + CTX_NM1M]
    call u512_cmp
    test eax, eax
    jz .next_base
    mov rax, [rsp + IP_S]
    dec rax
    mov [rsp + IP_J], rax
    test rax, rax
    jz .ip_ret0
.inner_j:
    MONT_MUL [rsp + IP_X], [rsp + IP_X], [rsp + IP_X], [rsp + IP_CTX]
    lea rcx, [rsp + IP_X]
    lea rdx, [rsp + IP_CTX + CTX_NM1M]
    call u512_cmp
    test eax, eax
    jz .next_base
    dec qword [rsp + IP_J]
    jnz .inner_j
    jmp .ip_ret0
.next_base:
    inc qword [rsp + IP_BI]
    cmp qword [rsp + IP_BI], 24
    jl .base_loop
.ip_ret1:
    mov eax, 1
.ip_done:
    FUNC_EPILOGUE
.ip_ret0:
    xor eax, eax
    FUNC_EPILOGUE

section .bss
pb_attempt_seed:        resq 1
section .text

; =============================================================================
; Progress helpers (stderr FBPROG lines, throttled by callers / stage events)
; =============================================================================

; void prog_pm1(uint64 found=rcx, uint64 b1=rdx, const U512* g=r8)
prog_pm1:
    cmp qword [rel progress_enabled], 0
    je .fast_ret
    FUNC_PROLOGUE 128
    mov r12, rcx
    mov r13, rdx
    mov r14, r8
    lea rax, [rel prog_buf]
    mov [rel buf_cursor], rax
    lea rcx, [rel p_pm1_a]
    call buf_append_str
    mov rcx, r13
    call buf_append_u64
    test r12, r12
    jz .nf
    lea rcx, [rel p_pm1_b]
    call buf_append_str
    mov rcx, r14
    lea rdx, [rel dec_tmp_buf]
    call u512_to_dec
    lea rcx, [rel dec_tmp_buf]
    call strlen_u64
    mov rcx, rax
    call buf_append_u64
    lea rcx, [rel p_pm1_hit_end]
    call buf_append_str
    jmp .write
.nf:
    lea rcx, [rel p_pm1_c]
    call buf_append_str
.write:
    lea rcx, [rel prog_buf]
    call strlen_u64
    mov rdx, rax
    lea rcx, [rel prog_buf]
    call stderr_write
    FUNC_EPILOGUE
.fast_ret:
    ret

; void prog_ecm(uint64 curves=rcx, uint64 maxCurves=rdx, uint64 b1=r8)
; Uses globals prog_found_v (0/1), prog_stage_v (1/2), prog_gptr_v (factor ptr).
prog_ecm:
    cmp qword [rel progress_enabled], 0
    je .fast_ret
    FUNC_PROLOGUE 128
    mov r12, rcx
    mov r13, rdx
    mov r14, r8
    lea rax, [rel prog_buf]
    mov [rel buf_cursor], rax
    lea rcx, [rel p_ecm_a]
    call buf_append_str
    mov rcx, r12
    call buf_append_u64
    lea rcx, [rel p_ecm_b]
    call buf_append_str
    mov rcx, r13
    call buf_append_u64
    lea rcx, [rel p_ecm_c]
    call buf_append_str
    mov rcx, r14
    call buf_append_u64
    cmp qword [rel prog_found_v], 0
    je .nf
    lea rcx, [rel p_ecm_hf]
    call buf_append_str
    mov rcx, [rel prog_stage_v]
    call buf_append_u64
    lea rcx, [rel p_ecm_fd]
    call buf_append_str
    mov rcx, [rel prog_gptr_v]
    lea rdx, [rel dec_tmp_buf]
    call u512_to_dec
    lea rcx, [rel dec_tmp_buf]
    call strlen_u64
    mov rcx, rax
    call buf_append_u64
    lea rcx, [rel p_ecm_end]
    call buf_append_str
    jmp .write
.nf:
    lea rcx, [rel p_ecm_nf]
    call buf_append_str
    mov rcx, [rel prog_stage_v]
    call buf_append_u64
    lea rcx, [rel p_ecm_end]
    call buf_append_str
.write:
    lea rcx, [rel prog_buf]
    call strlen_u64
    mov rdx, rax
    lea rcx, [rel prog_buf]
    call stderr_write
    FUNC_EPILOGUE
.fast_ret:
    ret

; =============================================================================
; Pollard-Brent rho (U512, Montgomery domain, inline MONT_MUL, m=256 batch)
; =============================================================================

PB_OUTG   equ 96
PB_NPTR   equ 104
PB_MAXST  equ 112
PB_MAXAT  equ 120
PB_CTX    equ 128
PB_CMONT  equ 400
PB_Y      equ 472
PB_X      equ 544
PB_YS     equ 608
PB_Q      equ 672
PB_DIFF   equ 736
PB_Y2     equ 800
PB_G      equ 864
PB_C64    equ 936
PB_ATT    equ 1008
PB_R      equ 1016
PB_K      equ 1024
PB_TOT    equ 1032
PB_LIM    equ 1040
PB_REML   equ 1048
PB_ITER   equ 1056

; int pollardBrent(U512* out_g=rcx, const U512* n=rdx, uint64 max_total_steps=r8, uint64 max_attempts=r9)
pollardBrent:
    FUNC_PROLOGUE 1120
    mov [rsp + PB_OUTG], rcx
    mov [rsp + PB_NPTR], rdx
    mov [rsp + PB_MAXST], r8
    mov [rsp + PB_MAXAT], r9
    ; even n -> return 2
    test byte [rdx], 1
    jnz .pb_odd
    mov rax, [rsp + PB_OUTG]
    mov qword [rax], 2
    xor edx, edx
    mov [rax + 8], rdx
    mov [rax + 16], rdx
    mov [rax + 24], rdx
    mov [rax + 32], rdx
    mov [rax + 40], rdx
    mov [rax + 48], rdx
    mov [rax + 56], rdx
    mov eax, 1
    FUNC_EPILOGUE
.pb_odd:
    lea rcx, [rsp + PB_CTX]
    mov rdx, [rsp + PB_NPTR]
    call mont_init
    mov qword [rsp + PB_TOT], 0
    mov qword [rsp + PB_ATT], 0
.pb_attempt_loop:
    mov rax, [rsp + PB_ATT]
    cmp rax, [rsp + PB_MAXAT]
    jae .pb_fail
    mov rax, [rsp + PB_TOT]
    cmp rax, [rsp + PB_MAXST]
    jae .pb_fail
    inc qword [rel st_rhoAttempts]
    ; c = pb_attempt_seed++, y = c + 1
    mov rax, [rel pb_attempt_seed]
    inc qword [rel pb_attempt_seed]
    lea rcx, [rsp + PB_C64]
    mov rdx, rax
    mov r12, rax
    mov r8, [rsp + PB_NPTR]
    call u64_mod_n
    lea rcx, [rsp + PB_CMONT]
    lea rdx, [rsp + PB_C64]
    lea r8, [rsp + PB_CTX]
    call to_mont
    lea rcx, [rsp + PB_C64]
    lea rdx, [r12 + 1]
    mov r8, [rsp + PB_NPTR]
    call u64_mod_n
    lea rcx, [rsp + PB_Y]
    lea rdx, [rsp + PB_C64]
    lea r8, [rsp + PB_CTX]
    call to_mont
    mov qword [rsp + PB_R], 1
    lea rcx, [rsp + PB_Q]
    lea rdx, [rsp + PB_CTX + CTX_ONEM]
    call u512_copy
    mov qword [rsp + PB_G], 1
    xor eax, eax
    mov [rsp + PB_G + 8], rax
    mov [rsp + PB_G + 16], rax
    mov [rsp + PB_G + 24], rax
    mov [rsp + PB_G + 32], rax
    mov [rsp + PB_G + 40], rax
    mov [rsp + PB_G + 48], rax
    mov [rsp + PB_G + 56], rax
.pb_outer_g:
    lea rcx, [rsp + PB_G]
    call u512_is_one
    test eax, eax
    jz .pb_handle_g
    mov rax, [rsp + PB_TOT]
    cmp rax, [rsp + PB_MAXST]
    jae .pb_next_attempt
    ; x = y
    COPY64_RSP PB_X, PB_Y
    ; advance r steps in batches of <= POLLARD_M
    mov rax, [rsp + PB_R]
    mov [rsp + PB_REML], rax
.pb_adv_batch:
    mov rax, [rsp + PB_REML]
    test rax, rax
    jz .pb_adv_done
    mov rcx, POLLARD_M
    cmp rax, rcx
    cmova rax, rcx
    mov rdx, [rsp + PB_MAXST]
    sub rdx, [rsp + PB_TOT]
    cmp rax, rdx
    cmova rax, rdx
    test rax, rax
    jz .pb_next_attempt
    mov [rsp + PB_LIM], rax
    mov [rsp + PB_ITER], rax
.pb_adv_loop:
    MONT_MUL [rsp + PB_Y2], [rsp + PB_Y], [rsp + PB_Y], [rsp + PB_CTX]
    ADD_MOD [rsp + PB_Y], [rsp + PB_Y2], [rsp + PB_CMONT], [rsp + PB_CTX]
    dec qword [rsp + PB_ITER]
    jnz .pb_adv_loop
    mov rax, [rsp + PB_LIM]
    add [rsp + PB_TOT], rax
    add [rel st_rhoSteps], rax
    sub [rsp + PB_REML], rax
    jmp .pb_adv_batch
.pb_adv_done:
    mov qword [rsp + PB_K], 0
.pb_while_k:
    mov rax, [rsp + PB_K]
    cmp rax, [rsp + PB_R]
    jge .pb_r_double
    lea rcx, [rsp + PB_G]
    call u512_is_one
    test eax, eax
    jz .pb_handle_g
    COPY64_RSP PB_YS, PB_Y
    mov rax, [rsp + PB_R]
    sub rax, [rsp + PB_K]
    mov rcx, POLLARD_M
    cmp rax, rcx
    cmova rax, rcx
    mov rdx, [rsp + PB_MAXST]
    sub rdx, [rsp + PB_TOT]
    cmp rax, rdx
    cmova rax, rdx
    test rax, rax
    jz .pb_next_attempt
    mov [rsp + PB_LIM], rax
    mov [rsp + PB_ITER], rax
.pb_for2_loop:
    MONT_MUL [rsp + PB_Y2], [rsp + PB_Y], [rsp + PB_Y], [rsp + PB_CTX]
    ADD_MOD [rsp + PB_Y], [rsp + PB_Y2], [rsp + PB_CMONT], [rsp + PB_CTX]
    SUB_MOD [rsp + PB_DIFF], [rsp + PB_X], [rsp + PB_Y], [rsp + PB_CTX]
    MONT_MUL [rsp + PB_Q], [rsp + PB_Q], [rsp + PB_DIFF], [rsp + PB_CTX]
    dec qword [rsp + PB_ITER]
    jnz .pb_for2_loop
    mov rax, [rsp + PB_LIM]
    add [rsp + PB_TOT], rax
    add [rel st_rhoSteps], rax
    lea rcx, [rsp + PB_G]
    lea rdx, [rsp + PB_Q]
    mov r8, [rsp + PB_NPTR]
    call u512_gcd
    inc qword [rel st_gcdCalls]
    add qword [rsp + PB_K], POLLARD_M
    jmp .pb_while_k
.pb_r_double:
    shl qword [rsp + PB_R], 1
    jmp .pb_outer_g
.pb_handle_g:
    lea rcx, [rsp + PB_G]
    mov rdx, [rsp + PB_NPTR]
    call u512_cmp
    test eax, eax
    jnz .pb_check_g_valid
.pb_g_eq_n_loop:
    mov rax, [rsp + PB_TOT]
    cmp rax, [rsp + PB_MAXST]
    jae .pb_next_attempt
    MONT_MUL [rsp + PB_Y2], [rsp + PB_YS], [rsp + PB_YS], [rsp + PB_CTX]
    ADD_MOD [rsp + PB_YS], [rsp + PB_Y2], [rsp + PB_CMONT], [rsp + PB_CTX]
    inc qword [rsp + PB_TOT]
    inc qword [rel st_rhoSteps]
    SUB_MOD [rsp + PB_DIFF], [rsp + PB_X], [rsp + PB_YS], [rsp + PB_CTX]
    lea rcx, [rsp + PB_G]
    lea rdx, [rsp + PB_DIFF]
    mov r8, [rsp + PB_NPTR]
    call u512_gcd
    inc qword [rel st_gcdCalls]
    lea rcx, [rsp + PB_G]
    call u512_is_one
    test eax, eax
    jnz .pb_g_eq_n_loop
.pb_check_g_valid:
    lea rcx, [rsp + PB_G]
    mov edx, 1
    call u512_cmp_u64
    cmp eax, 0
    jle .pb_next_attempt
    lea rcx, [rsp + PB_G]
    mov rdx, [rsp + PB_NPTR]
    call u512_cmp
    cmp eax, 0
    jge .pb_next_attempt
    mov rcx, [rsp + PB_OUTG]
    lea rdx, [rsp + PB_G]
    call u512_copy
    inc qword [rel st_pollardFinds]
    mov eax, 1
    FUNC_EPILOGUE
.pb_next_attempt:
    inc qword [rsp + PB_ATT]
    jmp .pb_attempt_loop
.pb_fail:
    xor eax, eax
    FUNC_EPILOGUE

; void push_factor(const U512* f=rcx) appends to global factors_buf
push_factor:
    mov rax, [rel factors_count]
    imul rax, rax, 64
    lea rdx, [rel factors_buf]
    add rdx, rax
    movdqu xmm0, [rcx]
    movdqu xmm1, [rcx + 16]
    movdqu xmm2, [rcx + 32]
    movdqu xmm3, [rcx + 48]
    movdqu [rdx], xmm0
    movdqu [rdx + 16], xmm1
    movdqu [rdx + 32], xmm2
    movdqu [rdx + 48], xmm3
    inc qword [rel factors_count]
    ret

; void push_factor_u64(uint64 v=rcx)
push_factor_u64:
    mov rax, [rel factors_count]
    imul rax, rax, 64
    lea rdx, [rel factors_buf]
    add rdx, rax
    mov [rdx], rcx
    xor ecx, ecx
    mov [rdx + 8], rcx
    mov [rdx + 16], rcx
    mov [rdx + 24], rcx
    mov [rdx + 32], rcx
    mov [rdx + 40], rcx
    mov [rdx + 48], rcx
    mov [rdx + 56], rcx
    inc qword [rel factors_count]
    ret

; void factorRecPollard(const U512* n=rcx) - MR + Pollard-Brent only (retries until found)
FRP_N   equ 96
FRP_G   equ 168
FRP_NG  equ 240
factorRecPollard:
    FUNC_PROLOGUE 352
    mov r13, rcx
    mov rdx, r13
    lea rcx, [rsp + FRP_N]
    call u512_copy
    lea rcx, [rsp + FRP_N]
    mov edx, 1
    call u512_cmp_u64
    cmp eax, 0
    jle .frp_done
    test byte [rsp + FRP_N], 1
    jnz .frp_odd
    mov ecx, 2
    call push_factor_u64
    lea rcx, [rsp + FRP_N]
    lea rdx, [rsp + FRP_N]
    mov r8d, 1
    call u512_shr
    lea rcx, [rsp + FRP_N]
    call factorRecPollard
    FUNC_EPILOGUE
.frp_odd:
    lea rcx, [rsp + FRP_N]
    call isPrime
    test eax, eax
    jz .frp_comp
    lea rcx, [rsp + FRP_N]
    call push_factor
    FUNC_EPILOGUE
.frp_comp:
    lea rcx, [rsp + FRP_G]
    lea rdx, [rsp + FRP_N]
    mov r8, POLLARD_MAX_STEPS
    mov r9, 100000
    call pollardBrent
    test eax, eax
    jz .frp_comp
    lea rcx, [rsp + FRP_NG]
    lea rdx, [rsp + FRP_N]
    lea r8, [rsp + FRP_G]
    call u512_div_u512
    lea rcx, [rsp + FRP_G]
    call factorRecPollard
    lea rcx, [rsp + FRP_NG]
    call factorRecPollard
.frp_done:
    FUNC_EPILOGUE

; uint64 get_prime_powers(uint64 B1=rcx) -> rax = clamped B1 used, fills pps_buf / pps_count
get_prime_powers:
    FUNC_PROLOGUE 128
    cmp rcx, 2
    jae .gp_ge2
    mov qword [rel pps_count], 0
    mov [rel pps_cache_b1], rcx
    mov rax, rcx
    FUNC_EPILOGUE
.gp_ge2:
    cmp rcx, MAX_B1_LIMIT
    jbe .gp_clamped
    mov rcx, MAX_B1_LIMIT
.gp_clamped:
    mov rax, [rel pps_cache_b1]
    cmp rax, rcx
    je .gp_cached
    mov r13, rcx
    lea rdi, [rel sieve_buf]
    xor eax, eax
    lea rcx, [r13 + 31]
    shr rcx, 3
    cld
    rep stosq
    mov r12, 2
    xor r15d, r15d
    lea rbx, [rel sieve_buf]
    lea r11, [rel pps_buf]
.siev_lp:
    cmp r12, r13
    ja .siev_done
    cmp byte [rbx + r12], 0
    jne .siev_next
    mov rdx, r12
    imul rdx, r12
.mark_lp:
    cmp rdx, r13
    ja .mark_done
    mov byte [rbx + rdx], 1
    add rdx, r12
    jmp .mark_lp
.mark_done:
    mov r14, r12
.q_lp:
    mov [r11 + r15*8], r14
    inc r15
    cmp r15, 1500000
    jae .siev_done
    mov rax, r14
    imul rax, r12
    cmp rax, r13
    ja .siev_next
    mov r14, rax
    jmp .q_lp
.siev_next:
    inc r12
    jmp .siev_lp
.siev_done:
    mov [rel pps_count], r15
    mov [rel pps_cache_b1], r13
    mov rax, r13
    FUNC_EPILOGUE
.gp_cached:
    mov rax, rcx
    FUNC_EPILOGUE

; int pm1Stage1(U512* out_g=rcx, const U512* n=rdx, uint64 B1=r8) -> eax 1/0
S1_OUTP    equ 96
S1_NP      equ 104
S1_CTX     equ 112
S1_A       equ 384
S1_DIFF    equ 456
S1_G       equ 528
S1_B1      equ 600
S1_RETRIED equ 608
S1_IDX     equ 616
S1_TMP     equ 624
pm1Stage1:
    FUNC_PROLOGUE 736
    mov [rsp + S1_OUTP], rcx
    mov [rsp + S1_NP], rdx
    mov [rsp + S1_B1], r8
    mov qword [rsp + S1_RETRIED], 0
.pm1_restart:
    mov rax, [rsp + S1_B1]
    test rax, rax
    jnz .s1_b1nz
    mov rax, PM1_DEFAULT_B1
    mov [rsp + S1_B1], rax
.s1_b1nz:
    cmp rax, [rel st_maxB1Used]
    jbe .s1_nob1up
    mov [rel st_maxB1Used], rax
.s1_nob1up:
    mov rcx, rax
    call get_prime_powers
    mov [rsp + S1_B1], rax
    lea rcx, [rsp + S1_CTX]
    mov rdx, [rsp + S1_NP]
    call mont_init
    mov qword [rsp + S1_TMP], 2
    xor eax, eax
    mov [rsp + S1_TMP + 8], rax
    mov [rsp + S1_TMP + 16], rax
    mov [rsp + S1_TMP + 24], rax
    mov [rsp + S1_TMP + 32], rax
    mov [rsp + S1_TMP + 40], rax
    mov [rsp + S1_TMP + 48], rax
    mov [rsp + S1_TMP + 56], rax
    lea rcx, [rsp + S1_A]
    lea rdx, [rsp + S1_TMP]
    lea r8, [rsp + S1_CTX]
    call to_mont
    mov qword [rsp + S1_IDX], 0
.pps_loop:
    mov rax, [rsp + S1_IDX]
    cmp rax, [rel pps_count]
    jae .pm1_not_found
    lea rcx, [rel pps_buf]
    mov r8, [rcx + rax*8]
    lea rcx, [rsp + S1_A]
    mov rdx, rcx
    lea r9, [rsp + S1_CTX]
    call mont_pow_u64
    mov rax, [rsp + S1_IDX]
    mov rcx, rax
    and rcx, 63
    cmp rcx, 63
    je .do_s1_gcd
    lea rcx, [rax + 1]
    cmp rcx, [rel pps_count]
    jne .pps_next
.do_s1_gcd:
    lea rcx, [rsp + S1_DIFF]
    lea rdx, [rsp + S1_A]
    lea r8, [rsp + S1_CTX + CTX_ONEM]
    lea r9, [rsp + S1_CTX]
    call u512_sub_mod
    lea rcx, [rsp + S1_G]
    lea rdx, [rsp + S1_DIFF]
    mov r8, [rsp + S1_NP]
    call u512_gcd
    inc qword [rel st_gcdCalls]
    lea rcx, [rsp + S1_G]
    call u512_is_one
    test eax, eax
    jnz .pps_next
    lea rcx, [rsp + S1_G]
    mov rdx, [rsp + S1_NP]
    call u512_cmp
    test eax, eax
    jz .pm1_overshoot
    ; 1 < g < n -> found!
    mov rcx, [rsp + S1_OUTP]
    lea rdx, [rsp + S1_G]
    call u512_copy
    mov ecx, 1
    mov rdx, [rsp + S1_B1]
    lea r8, [rsp + S1_G]
    call prog_pm1
    mov eax, 1
    FUNC_EPILOGUE
.pm1_overshoot:
    cmp qword [rsp + S1_RETRIED], 0
    jne .pm1_not_found
    cmp qword [rsp + S1_B1], 2000
    jb .pm1_not_found
    mov qword [rsp + S1_RETRIED], 1
    shr qword [rsp + S1_B1], 2
    jmp .pm1_restart
.pps_next:
    inc qword [rsp + S1_IDX]
    jmp .pps_loop
.pm1_not_found:
    xor ecx, ecx
    mov rdx, [rsp + S1_B1]
    xor r8d, r8d
    call prog_pm1
    xor eax, eax
    FUNC_EPILOGUE

; void recPm1(const U512* n=rcx) - p-1 Stage 1 then Pollard-Brent fallback
PM_N  equ 96
PM_G  equ 168
PM_NG equ 240
PM_C0 equ 312
recPm1:
    FUNC_PROLOGUE 368
    mov r13, rcx
    lea rcx, [rsp + PM_N]
    mov rdx, r13
    call u512_copy
    lea rcx, [rsp + PM_N]
    mov edx, 1
    call u512_cmp_u64
    cmp eax, 0
    jle .pmr_done
    test byte [rsp + PM_N], 1
    jz .pmr_fallback
    lea rcx, [rsp + PM_N]
    call isPrime
    test eax, eax
    jz .pmr_comp
    lea rcx, [rsp + PM_N]
    call push_factor
    FUNC_EPILOGUE
.pmr_comp:
    lea rcx, [rsp + PM_G]
    lea rdx, [rsp + PM_N]
    mov r8, [rel pm1_B1_param]
    call pm1Stage1
    test eax, eax
    jz .pmr_fallback
    mov rax, [rel factors_count]
    mov [rsp + PM_C0], rax
    lea rcx, [rsp + PM_G]
    call factorRecPollard
    mov rax, [rel factors_count]
    sub rax, [rsp + PM_C0]
    add [rel st_pm1Hits], rax
    lea rcx, [rsp + PM_NG]
    lea rdx, [rsp + PM_N]
    lea r8, [rsp + PM_G]
    call u512_div_u512
    lea rcx, [rsp + PM_NG]
    call recPm1
.pmr_done:
    FUNC_EPILOGUE
.pmr_fallback:
    lea rcx, [rsp + PM_N]
    call factorRecPollard
    FUNC_EPILOGUE

; =============================================================================
; ECM x-only Montgomery point arithmetic (fixed reference ladder invariants)
; All point coordinates and a24 in Montgomery domain; add_mod/sub_mod keep < n.
; =============================================================================

XD_OUTP equ 96
XD_X    equ 104
XD_Z    equ 176
XD_A    equ 248
XD_B    equ 320
XD_AA   equ 392
XD_BB   equ 464
XD_E    equ 536
XD_X2   equ 608
XD_T    equ 680
XD_U    equ 752
XD_Z2   equ 824
; void xDBL(XZPT* out_pt=rcx, const XZPT* in_pt=rdx)
xDBL:
    FUNC_PROLOGUE 1024
    mov [rsp + XD_OUTP], rcx
    mov r12, rdx
    movdqu xmm0, [r12]
    movdqu xmm1, [r12 + 16]
    movdqu xmm2, [r12 + 32]
    movdqu xmm3, [r12 + 48]
    movdqu [rsp + 104], xmm0
    movdqu [rsp + 120], xmm1
    movdqu [rsp + 136], xmm2
    movdqu [rsp + 152], xmm3
    movdqu xmm0, [r12 + 64]
    movdqu xmm1, [r12 + 80]
    movdqu xmm2, [r12 + 96]
    movdqu xmm3, [r12 + 112]
    movdqu [rsp + 176], xmm0
    movdqu [rsp + 192], xmm1
    movdqu [rsp + 208], xmm2
    movdqu [rsp + 224], xmm3
    ADD_MOD [rsp + XD_A], [rsp + XD_X], [rsp + XD_Z], [rel ecm_ctx]
    SUB_MOD [rsp + XD_B], [rsp + XD_X], [rsp + XD_Z], [rel ecm_ctx]
    MONT_MUL [rsp + XD_AA], [rsp + XD_A], [rsp + XD_A], [rel ecm_ctx]
    MONT_MUL [rsp + XD_BB], [rsp + XD_B], [rsp + XD_B], [rel ecm_ctx]
    SUB_MOD [rsp + XD_E], [rsp + XD_AA], [rsp + XD_BB], [rel ecm_ctx]
    MONT_MUL [rsp + XD_X2], [rsp + XD_AA], [rsp + XD_BB], [rel ecm_ctx]
    MONT_MUL [rsp + XD_T], [rel ecm_a24], [rsp + XD_E], [rel ecm_ctx]
    ADD_MOD [rsp + XD_U], [rsp + XD_BB], [rsp + XD_T], [rel ecm_ctx]
    MONT_MUL [rsp + XD_Z2], [rsp + XD_E], [rsp + XD_U], [rel ecm_ctx]
    mov r12, [rsp + XD_OUTP]
    movdqu xmm0, [rsp + 608]
    movdqu xmm1, [rsp + 624]
    movdqu xmm2, [rsp + 640]
    movdqu xmm3, [rsp + 656]
    movdqu [r12], xmm0
    movdqu [r12 + 16], xmm1
    movdqu [r12 + 32], xmm2
    movdqu [r12 + 48], xmm3
    movdqu xmm0, [rsp + 824]
    movdqu xmm1, [rsp + 840]
    movdqu xmm2, [rsp + 856]
    movdqu xmm3, [rsp + 872]
    movdqu [r12 + 64], xmm0
    movdqu [r12 + 80], xmm1
    movdqu [r12 + 96], xmm2
    movdqu [r12 + 112], xmm3
    FUNC_EPILOGUE

XA_OUTP equ 96
XA_PX   equ 104
XA_PZ   equ 176
XA_QX   equ 248
XA_QZ   equ 320
XA_DX   equ 392
XA_DZ   equ 464
XA_A    equ 536
XA_B    equ 608
XA_C    equ 680
XA_Dd   equ 752
XA_DA   equ 824
XA_CB   equ 904
XA_S    equ 984
XA_D    equ 1064
XA_S2   equ 1144
XA_D2   equ 1224
; void xADD(XZPT* out_pt=rcx, const XZPT* p_pt=rdx, const XZPT* q_pt=r8, const XZPT* d_pt=r9)
xADD:
    FUNC_PROLOGUE 1328
    mov [rsp + XA_OUTP], rcx
    mov r12, rdx
    movdqu xmm0, [r12]
    movdqu xmm1, [r12 + 16]
    movdqu xmm2, [r12 + 32]
    movdqu xmm3, [r12 + 48]
    movdqu [rsp + 104], xmm0
    movdqu [rsp + 120], xmm1
    movdqu [rsp + 136], xmm2
    movdqu [rsp + 152], xmm3
    movdqu xmm0, [r12 + 64]
    movdqu xmm1, [r12 + 80]
    movdqu xmm2, [r12 + 96]
    movdqu xmm3, [r12 + 112]
    movdqu [rsp + 176], xmm0
    movdqu [rsp + 192], xmm1
    movdqu [rsp + 208], xmm2
    movdqu [rsp + 224], xmm3
    mov r12, r8
    movdqu xmm0, [r12]
    movdqu xmm1, [r12 + 16]
    movdqu xmm2, [r12 + 32]
    movdqu xmm3, [r12 + 48]
    movdqu [rsp + 248], xmm0
    movdqu [rsp + 264], xmm1
    movdqu [rsp + 280], xmm2
    movdqu [rsp + 296], xmm3
    movdqu xmm0, [r12 + 64]
    movdqu xmm1, [r12 + 80]
    movdqu xmm2, [r12 + 96]
    movdqu xmm3, [r12 + 112]
    movdqu [rsp + 320], xmm0
    movdqu [rsp + 336], xmm1
    movdqu [rsp + 352], xmm2
    movdqu [rsp + 368], xmm3
    mov r12, r9
    movdqu xmm0, [r12]
    movdqu xmm1, [r12 + 16]
    movdqu xmm2, [r12 + 32]
    movdqu xmm3, [r12 + 48]
    movdqu [rsp + 392], xmm0
    movdqu [rsp + 408], xmm1
    movdqu [rsp + 424], xmm2
    movdqu [rsp + 440], xmm3
    movdqu xmm0, [r12 + 64]
    movdqu xmm1, [r12 + 80]
    movdqu xmm2, [r12 + 96]
    movdqu xmm3, [r12 + 112]
    movdqu [rsp + 464], xmm0
    movdqu [rsp + 480], xmm1
    movdqu [rsp + 496], xmm2
    movdqu [rsp + 512], xmm3
    ADD_MOD [rsp + XA_A], [rsp + XA_PX], [rsp + XA_PZ], [rel ecm_ctx]
    SUB_MOD [rsp + XA_B], [rsp + XA_PX], [rsp + XA_PZ], [rel ecm_ctx]
    ADD_MOD [rsp + XA_C], [rsp + XA_QX], [rsp + XA_QZ], [rel ecm_ctx]
    SUB_MOD [rsp + XA_Dd], [rsp + XA_QX], [rsp + XA_QZ], [rel ecm_ctx]
    MONT_MUL [rsp + XA_DA], [rsp + XA_Dd], [rsp + XA_A], [rel ecm_ctx]
    MONT_MUL [rsp + XA_CB], [rsp + XA_C], [rsp + XA_B], [rel ecm_ctx]
    ADD_MOD [rsp + XA_S], [rsp + XA_DA], [rsp + XA_CB], [rel ecm_ctx]
    SUB_MOD [rsp + XA_D], [rsp + XA_DA], [rsp + XA_CB], [rel ecm_ctx]
    MONT_MUL [rsp + XA_S2], [rsp + XA_S], [rsp + XA_S], [rel ecm_ctx]
    MONT_MUL [rsp + XA_D2], [rsp + XA_D], [rsp + XA_D], [rel ecm_ctx]
    MONT_MUL [rsp + XA_DA], [rsp + XA_DZ], [rsp + XA_S2], [rel ecm_ctx]
    MONT_MUL [rsp + XA_CB], [rsp + XA_DX], [rsp + XA_D2], [rel ecm_ctx]
    mov r12, [rsp + XA_OUTP]
    movdqu xmm0, [rsp + 824]
    movdqu xmm1, [rsp + 840]
    movdqu xmm2, [rsp + 856]
    movdqu xmm3, [rsp + 872]
    movdqu [r12], xmm0
    movdqu [r12 + 16], xmm1
    movdqu [r12 + 32], xmm2
    movdqu [r12 + 48], xmm3
    movdqu xmm0, [rsp + 904]
    movdqu xmm1, [rsp + 920]
    movdqu xmm2, [rsp + 936]
    movdqu xmm3, [rsp + 952]
    movdqu [r12 + 64], xmm0
    movdqu [r12 + 80], xmm1
    movdqu [r12 + 96], xmm2
    movdqu [r12 + 112], xmm3
    FUNC_EPILOGUE

L_OUTP   equ 96
L_K      equ 104
L_BITPOS equ 112
L_BIT    equ 120
L_SRC0   equ 128
L_SRC1   equ 136
L_R0     equ 144
L_R1     equ 272
L_D      equ 400
L_SUM    equ 528
L_DBL    equ 656
; void scalarMulX(XZPT* out_pt=rcx, const XZPT* in_pt=rdx, uint64 k=r8)
scalarMulX:
    FUNC_PROLOGUE 1152
    mov [rsp + L_OUTP], rcx
    mov [rsp + L_K], r8
    mov r12, rdx
    ; D = P, R0 = P
    mov r13, r12
    lea rcx, [rsp + L_D]
    mov rdx, r13
    call copy128_std
    lea rcx, [rsp + L_R0]
    mov rdx, r13
    call copy128_std
    test r8, r8
    jnz .k_nz
    ; k == 0 -> (one_mont, 0)
    mov rcx, [rsp + L_OUTP]
    lea rdx, [rel ecm_ctx + CTX_ONEM]
    call u512_copy
    mov rcx, [rsp + L_OUTP]
    xor eax, eax
    mov [rcx + 64], rax
    mov [rcx + 72], rax
    mov [rcx + 80], rax
    mov [rcx + 88], rax
    mov [rcx + 96], rax
    mov [rcx + 104], rax
    mov [rcx + 112], rax
    mov [rcx + 120], rax
    FUNC_EPILOGUE
.k_nz:
    ; R1 = xDBL(P)
    lea rcx, [rsp + L_R1]
    mov rdx, r12
    call xDBL
    cmp qword [rsp + L_K], 1
    jne .k_gt1
    mov rcx, [rsp + L_OUTP]
    lea rdx, [rsp + L_R0]
    call copy128_std
    FUNC_EPILOGUE
.k_gt1:
    mov rax, [rsp + L_K]
    bsr rax, rax
    dec rax
    mov [rsp + L_BITPOS], rax
.ladder_loop:
    ; bit = (k >> bitpos) & 1 via bt
    mov rdx, [rsp + L_K]
    mov rax, [rsp + L_BITPOS]
    bt rdx, rax
    setc al
    movzx eax, al
    mov [rsp + L_BIT], rax
    ; DBL = xDBL(bit ? R1 : R0)
    lea rdx, [rsp + L_R0]
    lea rax, [rsp + L_R1]
    cmp qword [rsp + L_BIT], 0
    cmovne rdx, rax
    lea rcx, [rsp + L_DBL]
    call xDBL
    ; SUM = xADD(R0, R1, D)
    lea rcx, [rsp + L_SUM]
    lea rdx, [rsp + L_R0]
    lea r8, [rsp + L_R1]
    lea r9, [rsp + L_D]
    call xADD
    ; src0 = bit ? SUM : DBL ; src1 = bit ? DBL : SUM
    lea rdx, [rsp + L_SUM]
    lea rax, [rsp + L_DBL]
    cmp qword [rsp + L_BIT], 0
    cmovz rdx, rax
    mov [rsp + L_SRC0], rdx
    lea rdx, [rsp + L_DBL]
    lea rax, [rsp + L_SUM]
    cmp qword [rsp + L_BIT], 0
    cmovz rdx, rax
    mov [rsp + L_SRC1], rdx
    ; R0 = [src0], R1 = [src1] (128B copies via rdi/rsi)
    lea rcx, [rsp + L_R0]
    mov rdx, [rsp + L_SRC0]
    call copy128_std
    lea rcx, [rsp + L_R1]
    mov rdx, [rsp + L_SRC1]
    call copy128_std
    dec qword [rsp + L_BITPOS]
    cmp qword [rsp + L_BITPOS], 0
    jge .ladder_loop
    mov rcx, [rsp + L_OUTP]
    lea rdx, [rsp + L_R0]
    call copy128_std
    FUNC_EPILOGUE

copy128_std:
    movdqu xmm0, [rdx]
    movdqu xmm1, [rdx + 16]
    movdqu xmm2, [rdx + 32]
    movdqu xmm3, [rdx + 48]
    movdqu [rcx], xmm0
    movdqu [rcx + 16], xmm1
    movdqu [rcx + 32], xmm2
    movdqu [rcx + 48], xmm3
    movdqu xmm0, [rdx + 64]
    movdqu xmm1, [rdx + 80]
    movdqu xmm2, [rdx + 96]
    movdqu xmm3, [rdx + 112]
    movdqu [rcx + 64], xmm0
    movdqu [rcx + 80], xmm1
    movdqu [rcx + 96], xmm2
    movdqu [rcx + 112], xmm3
    ret

SC_S64  equ 96
SC_SIG  equ 168
SC_U    equ 240
SC_V    equ 312
SC_TMP  equ 384
SC_U3   equ 456
SC_V3   equ 528
SC_VU   equ 600
SC_VU3  equ 672
SC_NUM  equ 744
SC_DEN  equ 816
SC_DN   equ 888
SC_G    equ 960
SC_INV  equ 1032
SC_INVM equ 1104
; int suyamaCurve(uint64 sigma=rcx) -> eax 0=ok, 1=factor(ecm_suyama_g), 2=skip
suyamaCurve:
    FUNC_PROLOGUE 1200
    mov [rsp + SC_S64], rcx
    xor eax, eax
    mov [rsp + SC_S64 + 8], rax
    mov [rsp + SC_S64 + 16], rax
    mov [rsp + SC_S64 + 24], rax
    mov [rsp + SC_S64 + 32], rax
    mov [rsp + SC_S64 + 40], rax
    mov [rsp + SC_S64 + 48], rax
    mov [rsp + SC_S64 + 56], rax
    lea rcx, [rsp + SC_SIG]
    lea rdx, [rsp + SC_S64]
    lea r8, [rel ecm_ctx]
    call to_mont
    ; u = (sigma^2 - 5) mod n in Mont domain
    MONT_MUL [rsp + SC_U], [rsp + SC_SIG], [rsp + SC_SIG], [rel ecm_ctx]
    ADD_MOD [rsp + SC_TMP], [rel ecm_ctx + CTX_ONEM], [rel ecm_ctx + CTX_ONEM], [rel ecm_ctx]
    ADD_MOD [rsp + SC_TMP], [rsp + SC_TMP], [rsp + SC_TMP], [rel ecm_ctx]
    ADD_MOD [rsp + SC_TMP], [rsp + SC_TMP], [rel ecm_ctx + CTX_ONEM], [rel ecm_ctx]
    SUB_MOD [rsp + SC_U], [rsp + SC_U], [rsp + SC_TMP], [rel ecm_ctx]
    ; v = 4*sigma in Mont domain
    ADD_MOD [rsp + SC_V], [rsp + SC_SIG], [rsp + SC_SIG], [rel ecm_ctx]
    ADD_MOD [rsp + SC_V], [rsp + SC_V], [rsp + SC_V], [rel ecm_ctx]
    ; u3 = u*u*u
    MONT_MUL [rsp + SC_TMP], [rsp + SC_U], [rsp + SC_U], [rel ecm_ctx]
    MONT_MUL [rsp + SC_U3], [rsp + SC_TMP], [rsp + SC_U], [rel ecm_ctx]
    ; v3 = v*v*v
    MONT_MUL [rsp + SC_TMP], [rsp + SC_V], [rsp + SC_V], [rel ecm_ctx]
    MONT_MUL [rsp + SC_V3], [rsp + SC_TMP], [rsp + SC_V], [rel ecm_ctx]
    ; vu = (v - u) mod n
    SUB_MOD [rsp + SC_VU], [rsp + SC_V], [rsp + SC_U], [rel ecm_ctx]
    MONT_MUL [rsp + SC_TMP], [rsp + SC_VU], [rsp + SC_VU], [rel ecm_ctx]
    MONT_MUL [rsp + SC_VU3], [rsp + SC_TMP], [rsp + SC_VU], [rel ecm_ctx]
    ; num = vu3 * (3u + v)
    ADD_MOD [rsp + SC_TMP], [rsp + SC_U], [rsp + SC_U], [rel ecm_ctx]
    ADD_MOD [rsp + SC_TMP], [rsp + SC_TMP], [rsp + SC_U], [rel ecm_ctx]
    ADD_MOD [rsp + SC_TMP], [rsp + SC_TMP], [rsp + SC_V], [rel ecm_ctx]
    MONT_MUL [rsp + SC_NUM], [rsp + SC_VU3], [rsp + SC_TMP], [rel ecm_ctx]
    ; den = 16 * u3 * v
    MONT_MUL [rsp + SC_TMP], [rsp + SC_U3], [rsp + SC_V], [rel ecm_ctx]
    ADD_MOD [rsp + SC_DEN], [rsp + SC_TMP], [rsp + SC_TMP], [rel ecm_ctx]
    ADD_MOD [rsp + SC_DEN], [rsp + SC_DEN], [rsp + SC_DEN], [rel ecm_ctx]
    ADD_MOD [rsp + SC_DEN], [rsp + SC_DEN], [rsp + SC_DEN], [rel ecm_ctx]
    ADD_MOD [rsp + SC_DEN], [rsp + SC_DEN], [rsp + SC_DEN], [rel ecm_ctx]
    ; convert den to normal and gcd(den, n)
    lea rcx, [rsp + SC_DN]
    lea rdx, [rsp + SC_DEN]
    lea r8, [rel ecm_ctx]
    call from_mont
    lea rcx, [rsp + SC_G]
    lea rdx, [rsp + SC_DN]
    lea r8, [rel ecm_n]
    call u512_gcd
    inc qword [rel st_gcdCalls]
    lea rcx, [rsp + SC_G]
    call u512_is_one
    test eax, eax
    jnz .sc_invert
    lea rcx, [rsp + SC_G]
    lea rdx, [rel ecm_n]
    call u512_cmp
    test eax, eax
    jz .sc_skip
    lea rcx, [rel ecm_suyama_g]
    lea rdx, [rsp + SC_G]
    call u512_copy
    mov eax, 1
    FUNC_EPILOGUE
.sc_invert:
    lea rcx, [rsp + SC_INV]
    lea rdx, [rsp + SC_DN]
    lea r8, [rel ecm_n]
    call modInv
    test eax, eax
    jz .sc_skip
    lea rcx, [rsp + SC_INVM]
    lea rdx, [rsp + SC_INV]
    lea r8, [rel ecm_ctx]
    call to_mont
    lea rcx, [rel ecm_a24]
    lea rdx, [rsp + SC_NUM]
    lea r8, [rsp + SC_INVM]
    lea r9, [rel ecm_ctx]
    call mont_mul512
    lea rcx, [rel ecm_a24]
    call u512_is_zero
    test eax, eax
    jnz .sc_skip
    lea rcx, [rsp + SC_U3]
    call u512_is_zero
    test eax, eax
    jnz .sc_skip
    lea rcx, [rsp + SC_V3]
    call u512_is_zero
    test eax, eax
    jnz .sc_skip
    lea rcx, [rel ecm_curve_p]
    lea rdx, [rsp + SC_U3]
    call u512_copy
    lea rcx, [rel ecm_curve_p + 64]
    lea rdx, [rsp + SC_V3]
    call u512_copy
    xor eax, eax
    FUNC_EPILOGUE
.sc_skip:
    mov eax, 2
    FUNC_EPILOGUE

section .bss
bi_inX:     resq 1
bi_inZ:     resq 1
bi_outX:    resq 1
bi_prefix:  resq 1
bi_start:   resq 1
bi_factor:  resb 64
section .text

; int batch_affine(uint64 count=rcx) -> eax 1=ok, 0=skip(g==n), 2=factor(bi_factor)
; Indices from bi_start to bi_start+count-1; computes outX[i] = inX[i]/inZ[i] in Mont domain.
BI_N     equ 96
BI_I     equ 104
BI_LAST  equ 112
BI_PTMP  equ 120
BI_PN    equ 192
BI_G     equ 264
BI_INV   equ 336
BI_ACCM  equ 408
BI_INVZ  equ 480
BI_ADDR  equ 552
BI_ZP    equ 560
BI_XP    equ 568
BI_OXP   equ 576
batch_affine:
    FUNC_PROLOGUE 720
    mov [rsp + BI_N], rcx
    test rcx, rcx
    jnz .ba_go
    mov eax, 1
    FUNC_EPILOGUE
.ba_go:
    mov r12, [rel bi_start]
    mov rax, rcx
    add rax, r12
    dec rax
    mov [rsp + BI_LAST], rax
    mov [rsp + BI_I], r12
.pfx_loop:
    ; compute dst = &prefix[i] (BI_ADDR), src = &inZ[i] (rdx)
    mov rax, [rsp + BI_I]
    shl rax, 6
    mov rcx, [rel bi_prefix]
    add rcx, rax
    mov [rsp + BI_ADDR], rcx
    mov rdx, [rel bi_inZ]
    add rdx, rax
    mov rax, [rsp + BI_I]
    cmp rax, r12
    jne .pfx_mul
    ; first element: prefix[i] = inZ[i]
    call u512_copy
    jmp .pfx_next
.pfx_mul:
    ; prefix[i] = mont_mul(prefix[i-1], inZ[i])
    mov r11, [rsp + BI_ADDR]
    sub r11, 64
    ; %2 = [r11] (prefix[i-1]), %3 = [rdx] (inZ[i])
    MONT_MUL [rsp + BI_PTMP], [r11], [rdx], [rel ecm_ctx]
    mov rcx, [rsp + BI_ADDR]
    lea rdx, [rsp + BI_PTMP]
    call u512_copy
.pfx_next:
    inc qword [rsp + BI_I]
    mov rax, [rsp + BI_I]
    cmp rax, [rsp + BI_LAST]
    jle .pfx_loop
    ; BI_ADDR holds &prefix[last]
    lea rcx, [rsp + BI_PN]
    mov rdx, [rsp + BI_ADDR]
    lea r8, [rel ecm_ctx]
    call from_mont
    lea rcx, [rsp + BI_G]
    lea rdx, [rsp + BI_PN]
    lea r8, [rel ecm_n]
    call u512_gcd
    inc qword [rel st_gcdCalls]
    lea rcx, [rsp + BI_G]
    call u512_is_one
    test eax, eax
    jnz .ba_invert
    lea rcx, [rsp + BI_G]
    lea rdx, [rel ecm_n]
    call u512_cmp
    test eax, eax
    jz .ba_skip
    lea rcx, [rel bi_factor]
    lea rdx, [rsp + BI_G]
    call u512_copy
    mov eax, 2
    FUNC_EPILOGUE
.ba_invert:
    lea rcx, [rsp + BI_INV]
    lea rdx, [rsp + BI_PN]
    lea r8, [rel ecm_n]
    call modInv
    test eax, eax
    jz .ba_skip
    lea rcx, [rsp + BI_ACCM]
    lea rdx, [rsp + BI_INV]
    lea r8, [rel ecm_ctx]
    call to_mont
    mov rax, [rsp + BI_LAST]
    mov [rsp + BI_I], rax
.bwd_loop:
    mov rax, [rsp + BI_I]
    shl rax, 6
    ; inZ[i] ptr in BI_ZP, inX[i] ptr in BI_XP, outX[i] ptr in BI_OXP
    mov rcx, [rel bi_inZ]
    add rcx, rax
    mov [rsp + BI_ZP], rcx
    mov rcx, [rel bi_inX]
    add rcx, rax
    mov [rsp + BI_XP], rcx
    mov rcx, [rel bi_outX]
    add rcx, rax
    mov [rsp + BI_OXP], rcx
    ; invZ_i
    mov rax, [rsp + BI_I]
    cmp rax, [rel bi_start]
    jle .bwd_start_eq
    mov r11, [rel bi_prefix]
    ; prefix[i-1] = bi_prefix + (i-1)*64
    mov rcx, rax
    dec rcx
    shl rcx, 6
    add r11, rcx
    MONT_MUL [rsp + BI_INVZ], [rsp + BI_ACCM], [r11], [rel ecm_ctx]
    jmp .bwd_have_invz
.bwd_start_eq:
    COPY64_RSP BI_INVZ, BI_ACCM
.bwd_have_invz:
    ; outX[i] = mont_mul(inX[i], invZ_i)
    mov rdx, [rsp + BI_XP]
    MONT_MUL [rsp + BI_PTMP], [rsp + BI_INVZ], [rdx], [rel ecm_ctx]
    mov rcx, [rsp + BI_OXP]
    lea rdx, [rsp + BI_PTMP]
    call u512_copy
    ; acc = acc * inZ[i]
    mov rcx, [rsp + BI_ZP]
    MONT_MUL [rsp + BI_ACCM], [rsp + BI_ACCM], [rcx], [rel ecm_ctx]
    dec qword [rsp + BI_I]
    mov rax, [rsp + BI_I]
    cmp rax, [rel bi_start]
    jge .bwd_loop
    mov eax, 1
    FUNC_EPILOGUE
.ba_skip:
    xor eax, eax
    FUNC_EPILOGUE


; int ecmFindFactor(const U512* out_g=rcx, const U512* n=rdx, uint64 B1=r8, uint64 B2=r9) -> eax 1/0
; Uses global ecm_param_maxcurves. Factor stored to out_g on return 1.
EF_OUTP   equ 96
EF_B1     equ 104
EF_B2     equ 112
EF_M      equ 120
EF_KSTART equ 128
EF_KEND   equ 136
EF_NUMG   equ 144
EF_CURVES equ 152
EF_MAXC   equ 160
EF_Q      equ 176
EF_TMPPT  equ 304
EF_S      equ 432
EF_PREV2  equ 560
EF_PREV1  equ 688
EF_GNEXT  equ 816
EF_G1     equ 944
EF_ACCM   equ 1016
EF_DIFF   equ 1088
EF_JPTR   equ 1160
EF_J      equ 1168
EF_IDX    equ 1176
EF_KE     equ 1184
EF_I      equ 1192
EF_GXCUR  equ 1200
EF_P0     equ 1264
EF_Dp     equ 1392
EF_KB     equ 1520
ecmFindFactor:
    FUNC_PROLOGUE 1568
    mov [rsp + EF_OUTP], rcx
    mov [rsp + EF_B1], r8
    mov [rsp + EF_B2], r9
    mov r13, rdx
    lea rcx, [rel ecm_n]
    mov rdx, r13
    call u512_copy
    mov rax, [rel ecm_param_maxcurves]
    test rax, rax
    jnz .ef_mcnz
    mov eax, 1
.ef_mcnz:
    mov [rsp + EF_MAXC], rax
    lea rcx, [rel ecm_ctx]
    lea rdx, [rel ecm_n]
    call mont_init
    mov rcx, [rsp + EF_B1]
    call get_prime_powers
    mov [rsp + EF_B1], rax
    mov rcx, [rel st_maxB1Used]
    cmp rax, rcx
    cmova rcx, rax
    mov [rel st_maxB1Used], rcx
    ; m = max(60, round(sqrt(max(1000, B2 - B1)))), capped to MAX_BABY
    mov rax, [rsp + EF_B2]
    mov rcx, [rsp + EF_B1]
    cmp rax, rcx
    jbe .ef_small_d
    sub rax, rcx
    jmp .ef_d_done
.ef_small_d:
    mov eax, 1000
.ef_d_done:
    cmp rax, 1000
    jae .ef_d_ge1000
    mov eax, 1000
.ef_d_ge1000:
    cvtsi2sd xmm0, rax
    sqrtsd xmm0, xmm0
    cvtsd2si rax, xmm0
    cmp rax, 60
    jae .ef_m60ok
    mov eax, 60
.ef_m60ok:
    cmp rax, MAX_BABY
    jbe .ef_mcapok
    mov eax, MAX_BABY
.ef_mcapok:
    mov [rsp + EF_M], rax
    ; kStart = max(3, floor(B1 / m))
    mov rax, [rsp + EF_B1]
    xor edx, edx
    div qword [rsp + EF_M]
    cmp rax, 3
    jae .ef_ks_ok
    mov eax, 3
.ef_ks_ok:
    mov [rsp + EF_KSTART], rax
    ; kEnd = ceil(B2 / m)
    mov rax, [rsp + EF_B2]
    xor edx, edx
    div qword [rsp + EF_M]
    test rdx, rdx
    jz .ef_ke_nz
    inc rax
.ef_ke_nz:
    mov [rsp + EF_KEND], rax
    cmp rax, [rsp + EF_KSTART]
    jl .ef_numg_zero
    sub rax, [rsp + EF_KSTART]
    inc rax
    cmp rax, MAX_GIANT
    jbe .ef_numg_store
    mov eax, MAX_GIANT
.ef_numg_store:
    mov [rsp + EF_NUMG], rax
    jmp .ef_params_ready
.ef_numg_zero:
    mov qword [rsp + EF_NUMG], 0
.ef_params_ready:
    mov qword [rsp + EF_CURVES], 0
.curve_loop:
    inc qword [rsp + EF_CURVES]
    inc qword [rel st_ecmCurves]
    mov rax, [rel ecm_sigma]
    lea rcx, [rax + 7]
    mov [rel ecm_sigma], rcx
    mov rcx, rax
    call suyamaCurve
    cmp eax, 1
    je .suyama_hit
    cmp eax, 2
    je .curve_progress_and_next
    ; Q = curve point P
    lea rcx, [rsp + EF_Q]
    lea rdx, [rel ecm_curve_p]
    call copy128_std
    ; ---- Stage 1 ----
    mov qword [rsp + EF_I], 0
    cmp qword [rel pps_count], 0
    je .stage1_gcd
.s1_loop:
    lea rcx, [rel pps_buf]
    mov rax, [rsp + EF_I]
    mov r8, [rcx + rax*8]
    lea rcx, [rsp + EF_Q]
    mov rdx, rcx
    call scalarMulX
    inc qword [rsp + EF_I]
    mov rax, [rsp + EF_I]
    cmp rax, [rel pps_count]
    jb .s1_loop
.stage1_gcd:
    lea rcx, [rsp + EF_G1]
    lea rdx, [rsp + EF_Q + PT_Z]
    lea r8, [rel ecm_n]
    call u512_gcd
    inc qword [rel st_gcdCalls]
    lea rcx, [rsp + EF_G1]
    call u512_is_one
    test eax, eax
    jnz .stage2_check
    lea rcx, [rsp + EF_G1]
    lea rdx, [rel ecm_n]
    call u512_cmp
    test eax, eax
    jz .curve_progress_and_next
    jmp .hit_stage1
.suyama_hit:
    lea rcx, [rsp + EF_G1]
    lea rdx, [rel ecm_suyama_g]
    call u512_copy
    jmp .hit_stage1

  ; ---------------- Stage 2 (BSGS) ----------------
.stage2_check:
    mov rax, [rsp + EF_B2]
    cmp rax, [rsp + EF_B1]
    jbe .curve_progress_and_next
    cmp qword [rsp + EF_NUMG], 0
    je .curve_progress_and_next
    cmp qword [rsp + EF_M], 2
    jb .curve_progress_and_next
    ; baby B_1 = Q
    lea rcx, [rel bX_arr + 64]
    lea rdx, [rsp + EF_Q + PT_X]
    call u512_copy
    lea rcx, [rel bZ_arr + 64]
    lea rdx, [rsp + EF_Q + PT_Z]
    call u512_copy
    ; baby B_2 = xDBL(Q)
    lea rcx, [rsp + EF_TMPPT]
    lea rdx, [rsp + EF_Q]
    call xDBL
    lea rcx, [rel bX_arr + 128]
    lea rdx, [rsp + EF_TMPPT + PT_X]
    call u512_copy
    lea rcx, [rel bZ_arr + 128]
    lea rdx, [rsp + EF_TMPPT + PT_Z]
    call u512_copy
    ; babies j = 3..m via differential chain
    mov qword [rsp + EF_J], 3
    mov rax, [rsp + EF_M]
    cmp rax, 3
    jb .babies_done
.baby_loop:
    ; P0 = (bX[j-1], bZ[j-1]) in EF_P0; Dp = (bX[j-2], bZ[j-2]) in EF_Dp
    mov rax, [rsp + EF_J]
    dec rax
    shl rax, 6
    lea rcx, [rel bX_arr]
    lea rdx, [rcx + rax]
    lea rcx, [rsp + EF_P0]
    call u512_copy
    mov rax, [rsp + EF_J]
    dec rax
    shl rax, 6
    lea rcx, [rel bZ_arr]
    lea rdx, [rcx + rax]
    lea rcx, [rsp + EF_P0 + PT_Z]
    call u512_copy
    mov rax, [rsp + EF_J]
    sub rax, 2
    shl rax, 6
    lea rcx, [rel bX_arr]
    lea rdx, [rcx + rax]
    lea rcx, [rsp + EF_Dp]
    call u512_copy
    mov rax, [rsp + EF_J]
    sub rax, 2
    shl rax, 6
    lea rcx, [rel bZ_arr]
    lea rdx, [rcx + rax]
    lea rcx, [rsp + EF_Dp + PT_Z]
    call u512_copy
    lea rcx, [rsp + EF_TMPPT]
    lea rdx, [rsp + EF_P0]
    lea r8, [rsp + EF_Q]
    lea r9, [rsp + EF_Dp]
    call xADD
    mov rax, [rsp + EF_J]
    shl rax, 6
    lea rcx, [rel bX_arr]
    add rcx, rax
    lea rdx, [rsp + EF_TMPPT + PT_X]
    call u512_copy
    mov rax, [rsp + EF_J]
    shl rax, 6
    lea rcx, [rel bZ_arr]
    add rcx, rax
    lea rdx, [rsp + EF_TMPPT + PT_Z]
    call u512_copy
    inc qword [rsp + EF_J]
    mov rax, [rsp + EF_J]
    cmp rax, [rsp + EF_M]
    jbe .baby_loop
.babies_done:
    ; batch invert baby Z -> affine bX_aff[1..m]
    lea rax, [rel bX_arr]
    mov [rel bi_inX], rax
    lea rax, [rel bZ_arr]
    mov [rel bi_inZ], rax
    lea rax, [rel bX_aff]
    mov [rel bi_outX], rax
    lea rax, [rel bPrefix]
    mov [rel bi_prefix], rax
    mov qword [rel bi_start], 1
    mov rcx, [rsp + EF_M]
    call batch_affine
    cmp eax, 2
    je .ba_baby_factor
    test eax, eax
    jz .curve_progress_and_next
    ; S = [m]Q
    lea rcx, [rsp + EF_S]
    lea rdx, [rsp + EF_Q]
    mov r8, [rsp + EF_M]
    call scalarMulX
    ; prev2 = [(kStart-2)*m]Q, prev1 = [(kStart-1)*m]Q
    mov rax, [rsp + EF_KSTART]
    sub rax, 2
    imul rax, [rsp + EF_M]
    lea rcx, [rsp + EF_PREV2]
    lea rdx, [rsp + EF_Q]
    mov r8, rax
    call scalarMulX
    mov rax, [rsp + EF_KSTART]
    dec rax
    imul rax, [rsp + EF_M]
    lea rcx, [rsp + EF_PREV1]
    lea rdx, [rsp + EF_Q]
    mov r8, rax
    call scalarMulX
    ; build giant chain G_{kStart + idx} for idx = 0..numG-1
    mov qword [rsp + EF_IDX], 0
.giant_loop:
    lea rcx, [rsp + EF_GNEXT]
    lea rdx, [rsp + EF_PREV1]
    lea r8, [rsp + EF_S]
    lea r9, [rsp + EF_PREV2]
    call xADD
    mov rax, [rsp + EF_IDX]
    shl rax, 6
    lea rcx, [rel gX_all]
    add rcx, rax
    lea rdx, [rsp + EF_GNEXT + PT_X]
    call u512_copy
    mov rax, [rsp + EF_IDX]
    shl rax, 6
    lea rcx, [rel gZ_all]
    add rcx, rax
    lea rdx, [rsp + EF_GNEXT + PT_Z]
    call u512_copy
    ; prev2 = prev1; prev1 = G_next
    lea rcx, [rsp + EF_PREV2]
    lea rdx, [rsp + EF_PREV1]
    call copy128_std
    lea rcx, [rsp + EF_PREV1]
    lea rdx, [rsp + EF_GNEXT]
    call copy128_std
    inc qword [rsp + EF_IDX]
    mov rax, [rsp + EF_IDX]
    cmp rax, [rsp + EF_NUMG]
    jb .giant_loop
    ; batch invert giant Z -> affine gX_aff[0..numG-1]
    lea rax, [rel gX_all]
    mov [rel bi_inX], rax
    lea rax, [rel gZ_all]
    mov [rel bi_inZ], rax
    lea rax, [rel gX_aff]
    mov [rel bi_outX], rax
    lea rax, [rel gPrefix]
    mov [rel bi_prefix], rax
    mov qword [rel bi_start], 0
    mov rcx, [rsp + EF_NUMG]
    call batch_affine
    cmp eax, 2
    je .ba_baby_factor
    test eax, eax
    jz .curve_progress_and_next

    ; Cross-product accumulation in chunks of 8 giant steps
    mov qword [rsp + EF_KB], 0
.chunk_loop:
    mov rax, [rsp + EF_KB]
    cmp rax, [rsp + EF_NUMG]
    jge .curve_progress_and_next
    add rax, 8
    cmp rax, [rsp + EF_NUMG]
    jbe .ke_ok
    mov rax, [rsp + EF_NUMG]
.ke_ok:
    mov [rsp + EF_KE], rax
    ; acc_m = one_mont
    lea rcx, [rsp + EF_ACCM]
    lea rdx, [rel ecm_ctx + CTX_ONEM]
    call u512_copy
    mov rax, [rsp + EF_KB]
    mov [rsp + EF_IDX], rax
.g_idx_loop:
    ; load gX_aff[idx] into stack EF_GXCUR
    mov rax, [rsp + EF_IDX]
    shl rax, 6
    lea rcx, [rel gX_aff]
    add rcx, rax
    movdqu xmm0, [rcx]
    movdqu xmm1, [rcx + 16]
    movdqu xmm2, [rcx + 32]
    movdqu xmm3, [rcx + 48]
    movdqu [rsp + EF_GXCUR], xmm0
    movdqu [rsp + EF_GXCUR + 16], xmm1
    movdqu [rsp + EF_GXCUR + 32], xmm2
    movdqu [rsp + EF_GXCUR + 48], xmm3
    ; inner j = 1..m accumulate acc_m *= (bX_aff[j] - gX_aff[idx]) mod n
    lea rax, [rel bX_aff + 64]
    mov [rsp + EF_JPTR], rax
    mov qword [rsp + EF_J], 1
.j_inner:
    mov rcx, [rsp + EF_JPTR]
    SUB_MOD [rsp + EF_DIFF], [rsp + EF_GXCUR], [rcx], [rel ecm_ctx]
    MONT_MUL [rsp + EF_ACCM], [rsp + EF_ACCM], [rsp + EF_DIFF], [rel ecm_ctx]
    add qword [rsp + EF_JPTR], 64
    inc qword [rsp + EF_J]
    mov rax, [rsp + EF_J]
    cmp rax, [rsp + EF_M]
    jle .j_inner
    inc qword [rsp + EF_IDX]
    mov rax, [rsp + EF_IDX]
    cmp rax, [rsp + EF_KE]
    jl .g_idx_loop
    ; gcd(acc_m, n)
    lea rcx, [rsp + EF_G1]
    lea rdx, [rsp + EF_ACCM]
    lea r8, [rel ecm_n]
    call u512_gcd
    inc qword [rel st_gcdCalls]
    lea rcx, [rsp + EF_G1]
    call u512_is_one
    test eax, eax
    jnz .next_chunk
    lea rcx, [rsp + EF_G1]
    lea rdx, [rel ecm_n]
    call u512_cmp
    test eax, eax
    jnz .hit_stage2
    ; g == n -> fallback individual terms in this chunk
    mov rax, [rsp + EF_KB]
    mov [rsp + EF_IDX], rax
.fb_g_loop:
    mov rax, [rsp + EF_IDX]
    shl rax, 6
    lea rcx, [rel gX_aff]
    add rcx, rax
    movdqu xmm0, [rcx]
    movdqu xmm1, [rcx + 16]
    movdqu xmm2, [rcx + 32]
    movdqu xmm3, [rcx + 48]
    movdqu [rsp + EF_GXCUR], xmm0
    movdqu [rsp + EF_GXCUR + 16], xmm1
    movdqu [rsp + EF_GXCUR + 32], xmm2
    movdqu [rsp + EF_GXCUR + 48], xmm3
    lea rax, [rel bX_aff + 64]
    mov [rsp + EF_JPTR], rax
    mov qword [rsp + EF_J], 1
.fb_j_loop:
    mov rcx, [rsp + EF_JPTR]
    SUB_MOD [rsp + EF_DIFF], [rsp + EF_GXCUR], [rcx], [rel ecm_ctx]
    lea rcx, [rsp + EF_G1]
    lea rdx, [rsp + EF_DIFF]
    lea r8, [rel ecm_n]
    call u512_gcd
    inc qword [rel st_gcdCalls]
    lea rcx, [rsp + EF_G1]
    call u512_is_one
    test eax, eax
    jnz .fb_j_next
    lea rcx, [rsp + EF_G1]
    lea rdx, [rel ecm_n]
    call u512_cmp
    test eax, eax
    jnz .hit_stage2
.fb_j_next:
    add qword [rsp + EF_JPTR], 64
    inc qword [rsp + EF_J]
    mov rax, [rsp + EF_J]
    cmp rax, [rsp + EF_M]
    jle .fb_j_loop
    inc qword [rsp + EF_IDX]
    mov rax, [rsp + EF_IDX]
    cmp rax, [rsp + EF_KE]
    jl .fb_g_loop
.next_chunk:
    add qword [rsp + EF_KB], 8
    jmp .chunk_loop
.ba_baby_factor:
    lea rcx, [rsp + EF_G1]
    lea rdx, [rel bi_factor]
    call u512_copy
    jmp .hit_stage2

; ---------------- Hits & curve end ----------------
.hit_stage1:
    mov qword [rel prog_found_v], 1
    mov qword [rel prog_stage_v], 1
    lea rax, [rsp + EF_G1]
    mov [rel prog_gptr_v], rax
    inc qword [rel st_ecmStage1Hits]
    mov qword [rel ecm_last_stage], 1
    jmp .emit_hit_common
.hit_stage2:
    mov qword [rel prog_found_v], 1
    mov qword [rel prog_stage_v], 2
    lea rax, [rsp + EF_G1]
    mov [rel prog_gptr_v], rax
    inc qword [rel st_ecmStage2Hits]
    mov qword [rel ecm_last_stage], 2
.emit_hit_common:
    mov rcx, [rsp + EF_OUTP]
    lea rdx, [rsp + EF_G1]
    call u512_copy
    mov rcx, [rsp + EF_CURVES]
    mov rdx, [rsp + EF_MAXC]
    mov r8, [rsp + EF_B1]
    call prog_ecm
    call qpc_now
    mov [rel prog_last_qpc], rax
    mov eax, 1
    FUNC_EPILOGUE

.curve_progress_and_next:
    ; emit throttled non-hit progress: curve 1, level end, or >=150ms since last
    cmp qword [rsp + EF_CURVES], 1
    je .do_nf_prog
    mov rax, [rsp + EF_CURVES]
    cmp rax, [rsp + EF_MAXC]
    je .do_nf_prog
    cmp qword [rel progress_enabled], 0
    je .after_nf_prog
    call qpc_now
    sub rax, [rel prog_last_qpc]
    cmp rax, [rel prog_throttle_ticks]
    jb .after_nf_prog
    jmp .do_nf_prog_emit
.do_nf_prog:
    cmp qword [rel progress_enabled], 0
    je .after_nf_prog
.do_nf_prog_emit:
    call qpc_now
    mov [rel prog_last_qpc], rax
    mov qword [rel prog_found_v], 0
    mov qword [rel prog_stage_v], 1
    mov qword [rel prog_gptr_v], 0
    mov rcx, [rsp + EF_CURVES]
    mov rdx, [rsp + EF_MAXC]
    mov r8, [rsp + EF_B1]
    call prog_ecm
.after_nf_prog:
    mov rax, [rsp + EF_CURVES]
    cmp rax, [rsp + EF_MAXC]
    jl .curve_loop
    xor eax, eax
    FUNC_EPILOGUE

; =============================================================================
; Mode drivers: ECM pre-clean, graded ECM factorization, hybrid auto
; =============================================================================

; void precleanRec(const U512* n=rcx) - <=200k-step Pollard pre-clean + MR
PC_N  equ 96
PC_G  equ 168
PC_NG equ 240
precleanRec:
    FUNC_PROLOGUE 352
    mov r13, rcx
    lea rcx, [rsp + PC_N]
    mov rdx, r13
    call u512_copy
    lea rcx, [rsp + PC_N]
    mov edx, 1
    call u512_cmp_u64
    cmp eax, 0
    jle .pc_done
    test byte [rsp + PC_N], 1
    jnz .pc_odd
    mov ecx, 2
    call push_factor_u64
    lea rcx, [rsp + PC_N]
    lea rdx, [rsp + PC_N]
    mov r8d, 1
    call u512_shr
    lea rcx, [rsp + PC_N]
    call precleanRec
    FUNC_EPILOGUE
.pc_odd:
    lea rcx, [rsp + PC_N]
    call isPrime
    test eax, eax
    jz .pc_comp
    lea rcx, [rsp + PC_N]
    call push_factor
    FUNC_EPILOGUE
.pc_comp:
    lea rcx, [rsp + PC_G]
    lea rdx, [rsp + PC_N]
    mov r8, PRECLEAN_STEPS
    mov r9, 8
    call pollardBrent
    test eax, eax
    jz .pc_stubborn
    lea rcx, [rsp + PC_G]
    call factorRecPollard
    lea rcx, [rsp + PC_NG]
    lea rdx, [rsp + PC_N]
    lea r8, [rsp + PC_G]
    call u512_div_u512
    lea rcx, [rsp + PC_NG]
    call precleanRec
    FUNC_EPILOGUE
.pc_stubborn:
    mov rax, [rel ecm_work_count]
    cmp rax, 1024
    jae .pc_fallback_poll
    imul rax, rax, 64
    lea rcx, [rel ecm_work]
    add rcx, rax
    lea rdx, [rsp + PC_N]
    call u512_copy
    inc qword [rel ecm_work_count]
    FUNC_EPILOGUE
.pc_fallback_poll:
    lea rcx, [rsp + PC_N]
    call factorRecPollard
.pc_done:
    FUNC_EPILOGUE

; void ecmFactorOne(const U512* n=rcx) - pure graded ECM ladder to full factorization
EO_N    equ 96
EO_G    equ 168
EO_NG   equ 240
EO_B1   equ 312
EO_B2   equ 320
EO_MC   equ 328
EO_PASS equ 336
ecmFactorOne:
    FUNC_PROLOGUE 400
    mov r13, rcx
    lea rcx, [rsp + EO_N]
    mov rdx, r13
    call u512_copy
    lea rcx, [rsp + EO_N]
    mov edx, 1
    call u512_cmp_u64
    cmp eax, 0
    jle .eo_done
    test byte [rsp + EO_N], 1
    jnz .eo_odd
    mov ecx, 2
    call push_factor_u64
    lea rcx, [rsp + EO_N]
    lea rdx, [rsp + EO_N]
    mov r8d, 1
    call u512_shr
    lea rcx, [rsp + EO_N]
    call ecmFactorOne
    FUNC_EPILOGUE
.eo_odd:
    lea rcx, [rsp + EO_N]
    call isPrime
    test eax, eax
    jz .eo_comp
    lea rcx, [rsp + EO_N]
    call push_factor
    FUNC_EPILOGUE
.eo_comp:
    mov qword [rsp + EO_PASS], 0
.eo_pass_loop:
    ; determine B1, B2, maxCurves for this pass
    mov rax, [rel b1_arg]
    test rax, rax
    jnz .eo_custom_b
    mov rax, [rel b2_arg]
    test rax, rax
    jnz .eo_custom_b
    ; default graded ladder: pass 0..2 use table, pass >=3 escalate
    mov rax, [rsp + EO_PASS]
    cmp rax, 3
    jb .eo_std_pass
    ; pass >= 3: B1 = min(MAX_B1_LIMIT, 250000 << min(pass-3, 6))
    mov rcx, rax
    sub rcx, 3
    cmp rcx, 6
    jbe .eo_sh_ok
    mov ecx, 6
.eo_sh_ok:
    mov eax, 250000
    shl rax, cl
    cmp rax, MAX_B1_LIMIT
    jbe .eo_b1_capped
    mov eax, MAX_B1_LIMIT
.eo_b1_capped:
    mov [rsp + EO_B1], rax
    imul rax, rax, 25
    mov [rsp + EO_B2], rax
    mov rax, [rel curves_arg]
    test rax, rax
    jnz .eo_mc_set
    mov eax, 400
    jmp .eo_mc_set
.eo_std_pass:
    cmp rax, 0
    je .eo_lv0
    cmp rax, 1
    je .eo_lv1
    ; level 2: B1=50000, B2=1250000, curves=200
    mov qword [rsp + EO_B1], 50000
    mov qword [rsp + EO_B2], 1250000
    mov eax, 200
    jmp .eo_std_mc
.eo_lv0:
    mov qword [rsp + EO_B1], 2000
    mov qword [rsp + EO_B2], 50000
    mov eax, 25
    jmp .eo_std_mc
.eo_lv1:
    mov qword [rsp + EO_B1], 11000
    mov qword [rsp + EO_B2], 275000
    mov eax, 80
.eo_std_mc:
    mov rcx, [rel curves_arg]
    test rcx, rcx
    jz .eo_mc_store
    mov rax, rcx
    jmp .eo_mc_store
.eo_mc_set:
    ; rax already holds chosen maxCurves (for pass>=3 path when curves_arg>0 it fell through? fix below)
.eo_mc_store:
    mov [rsp + EO_MC], rax
    jmp .eo_params_done
.eo_custom_b:
    mov rax, [rel b1_arg]
    test rax, rax
    jnz .eo_cb1_ok
    mov eax, 11000
.eo_cb1_ok:
    cmp rax, MAX_B1_LIMIT
    jbe .eo_cb1_cap
    mov eax, MAX_B1_LIMIT
.eo_cb1_cap:
    mov [rsp + EO_B1], rax
    mov rcx, [rel b2_arg]
    test rcx, rcx
    jnz .eo_cb2_ok
    imul rcx, rax, 25
    mov rdx, rax
    add rdx, 1000
    cmp rcx, rdx
    jae .eo_cb2_ok
    mov rcx, rdx
.eo_cb2_ok:
    cmp rcx, 1000000000
    jbe .eo_cb2_cap
    mov rcx, 1000000000
.eo_cb2_cap:
    mov [rsp + EO_B2], rcx
    mov rax, [rel curves_arg]
    test rax, rax
    jnz .eo_mc_store
    mov eax, 80
    jmp .eo_mc_store
.eo_params_done:
    mov rax, [rsp + EO_MC]
    test rax, rax
    jnz .eo_mc_nz
    mov eax, 1
    mov [rsp + EO_MC], rax
.eo_mc_nz:
    mov [rel ecm_param_maxcurves], rax
    lea rcx, [rsp + EO_G]
    lea rdx, [rsp + EO_N]
    mov r8, [rsp + EO_B1]
    mov r9, [rsp + EO_B2]
    call ecmFindFactor
    test eax, eax
    jnz .eo_found
    inc qword [rsp + EO_PASS]
    jmp .eo_pass_loop
.eo_found:
    lea rcx, [rsp + EO_NG]
    lea rdx, [rsp + EO_N]
    lea r8, [rsp + EO_G]
    call u512_div_u512
    lea rcx, [rsp + EO_G]
    call ecmFactorOne
    lea rcx, [rsp + EO_NG]
    call ecmFactorOne
.eo_done:
    FUNC_EPILOGUE

; void autoRec(const U512* n=rcx) - P-1 precheck -> Pollard -> ECM fallback
AR_N  equ 96
AR_G  equ 168
AR_NG equ 240
AR_C0 equ 312
autoRec:
    FUNC_PROLOGUE 368
    mov r13, rcx
    lea rcx, [rsp + AR_N]
    mov rdx, r13
    call u512_copy
    lea rcx, [rsp + AR_N]
    mov edx, 1
    call u512_cmp_u64
    cmp eax, 0
    jle .ar_done
    test byte [rsp + AR_N], 1
    jnz .ar_odd
    mov ecx, 2
    call push_factor_u64
    lea rcx, [rsp + AR_N]
    lea rdx, [rsp + AR_N]
    mov r8d, 1
    call u512_shr
    lea rcx, [rsp + AR_N]
    call autoRec
    FUNC_EPILOGUE
.ar_odd:
    lea rcx, [rsp + AR_N]
    call isPrime
    test eax, eax
    jz .ar_comp
    lea rcx, [rsp + AR_N]
    call push_factor
    FUNC_EPILOGUE
.ar_comp:
    ; low-cost p-1 precheck if budget remains
    cmp qword [rel auto_pm1_left], 0
    je .ar_pollard
    dec qword [rel auto_pm1_left]
    mov r8, [rel b1_arg]
    test r8, r8
    jnz .ar_have_b1
    mov r8, AUTO_PM1_B1
.ar_have_b1:
    lea rcx, [rsp + AR_G]
    lea rdx, [rsp + AR_N]
    call pm1Stage1
    test eax, eax
    jz .ar_pollard
    ; p-1 precheck found g
    mov rax, [rel factors_count]
    mov [rsp + AR_C0], rax
    lea rcx, [rsp + AR_G]
    call autoRec
    mov rax, [rel factors_count]
    sub rax, [rsp + AR_C0]
    add [rel st_pm1Hits], rax
    lea rcx, [rsp + AR_NG]
    lea rdx, [rsp + AR_N]
    lea r8, [rsp + AR_G]
    call u512_div_u512
    lea rcx, [rsp + AR_NG]
    call autoRec
    FUNC_EPILOGUE
.ar_pollard:
    lea rcx, [rsp + AR_G]
    lea rdx, [rsp + AR_N]
    mov r8, AUTO_POLL_BUDGET
    mov r9, 64
    call pollardBrent
    test eax, eax
    jz .ar_ecm
    lea rcx, [rsp + AR_NG]
    lea rdx, [rsp + AR_N]
    lea r8, [rsp + AR_G]
    call u512_div_u512
    lea rcx, [rsp + AR_G]
    call autoRec
    lea rcx, [rsp + AR_NG]
    call autoRec
    FUNC_EPILOGUE
.ar_ecm:
    lea rcx, [rsp + AR_N]
    call ecmFactorOne
.ar_done:
    FUNC_EPILOGUE

; =============================================================================
; factorCore: trial division + mode driver + ascending sort (timed region)
; =============================================================================
FC_REM  equ 96
FC_TQ   equ 168
FC_IDX  equ 240
FC_KEY  equ 248
factorCore:
    FUNC_PROLOGUE 384
    mov r13, rcx
    mov qword [rel factors_count], 0
    mov qword [rel ecm_work_count], 0
    mov qword [rel auto_pm1_left], 2
    lea rcx, [rsp + FC_REM]
    mov rdx, r13
    call u512_copy
    mov qword [rsp + FC_IDX], 0
.td_loop:
    cmp qword [rsp + FC_IDX], SMALL_TRIAL_N
    jge .td_done
    mov rax, [rsp + FC_IDX]
    lea rcx, [rel small_primes]
    mov r12, [rcx + rax*8]
    mov rax, r12
    imul rax, rax
    lea rcx, [rsp + FC_REM]
    mov rdx, rax
    call u512_cmp_u64
    cmp eax, 0
    jl .td_done
.td_div_lp:
    inc qword [rel st_trialDivisions]
    lea rcx, [rsp + FC_TQ]
    lea rdx, [rsp + FC_REM]
    mov r8, r12
    call u512_div_u64
    test rax, rax
    jnz .td_not_div
    mov rcx, r12
    call push_factor_u64
    lea rcx, [rsp + FC_REM]
    lea rdx, [rsp + FC_TQ]
    call u512_copy
    lea rcx, [rsp + FC_REM]
    mov edx, 1
    call u512_cmp_u64
    test eax, eax
    jz .td_done
    jmp .td_div_lp
.td_not_div:
    inc qword [rsp + FC_IDX]
    jmp .td_loop
.td_done:
    lea rcx, [rsp + FC_REM]
    mov edx, 1
    call u512_cmp_u64
    cmp eax, 0
    jle .fc_sort
    mov rax, [rel g_algo_mode]
    cmp rax, ALGO_POLLARD
    je .fc_m_pollard
    cmp rax, ALGO_PMINUS1
    je .fc_m_pm1
    cmp rax, ALGO_ECM
    je .fc_m_ecm
    ; default auto
    lea rcx, [rsp + FC_REM]
    call autoRec
    jmp .fc_sort
.fc_m_pollard:
    lea rcx, [rsp + FC_REM]
    call factorRecPollard
    jmp .fc_sort
.fc_m_pm1:
    lea rcx, [rsp + FC_REM]
    call recPm1
    jmp .fc_sort
.fc_m_ecm:
    lea rcx, [rsp + FC_REM]
    call precleanRec
.fc_ecm_work_loop:
    mov rax, [rel ecm_work_count]
    test rax, rax
    jz .fc_sort
    dec rax
    mov [rel ecm_work_count], rax
    imul rax, rax, 64
    lea rcx, [rel ecm_work]
    add rcx, rax
    call ecmFactorOne
    jmp .fc_ecm_work_loop
.fc_sort:
    mov r13, [rel factors_count]
    cmp r13, 1
    jle .fc_done
    lea r15, [rel factors_buf]
    mov r14, 1
.sort_outer:
    cmp r14, r13
    jge .fc_done
    mov rax, r14
    shl rax, 6
    lea rbx, [r15 + rax]
    movdqu xmm0, [rbx]
    movdqu xmm1, [rbx + 16]
    movdqu xmm2, [rbx + 32]
    movdqu xmm3, [rbx + 48]
    movdqu [rsp + FC_KEY], xmm0
    movdqu [rsp + FC_KEY + 16], xmm1
    movdqu [rsp + FC_KEY + 32], xmm2
    movdqu [rsp + FC_KEY + 48], xmm3
    lea r12, [r14 - 1]
.sort_inner:
    test r12, r12
    js .sort_place
    mov rax, r12
    shl rax, 6
    lea rcx, [r15 + rax]
    lea rdx, [rsp + FC_KEY]
    call u512_cmp
    cmp eax, 0
    jle .sort_place
    mov rax, r12
    shl rax, 6
    lea rcx, [r15 + rax]
    movdqu xmm0, [rcx]
    movdqu xmm1, [rcx + 16]
    movdqu xmm2, [rcx + 32]
    movdqu xmm3, [rcx + 48]
    movdqu [rcx + 64], xmm0
    movdqu [rcx + 80], xmm1
    movdqu [rcx + 96], xmm2
    movdqu [rcx + 112], xmm3
    dec r12
    jmp .sort_inner
.sort_place:
    lea rax, [r12 + 1]
    shl rax, 6
    lea rcx, [r15 + rax]
    movdqu xmm0, [rsp + FC_KEY]
    movdqu xmm1, [rsp + FC_KEY + 16]
    movdqu xmm2, [rsp + FC_KEY + 32]
    movdqu xmm3, [rsp + FC_KEY + 48]
    movdqu [rcx], xmm0
    movdqu [rcx + 16], xmm1
    movdqu [rcx + 32], xmm2
    movdqu [rcx + 48], xmm3
    inc r14
    jmp .sort_outer
.fc_done:
    FUNC_EPILOGUE

; =============================================================================
; main(int argc=ecx, char** argv=rdx)
; =============================================================================
M_NUMARG   equ 96
M_WARMUP   equ 104
M_DIGITS   equ 112
M_KNS      equ 120
M_WS       equ 128
M_BITS     equ 200
M_ALGO_ARG equ 208

main:
    FUNC_PROLOGUE 256
    mov r12d, ecx
    mov r13, rdx
    call qpc_now
    mov [rel t_total_start], rax
    lea rcx, [rel freq]
    call QueryPerformanceFrequency
    mov rax, [rel freq]
    imul rax, rax, 3
    xor edx, edx
    mov rcx, 20
    div rcx
    test rax, rax
    jnz .thr_ok
    mov eax, 1
.thr_ok:
    mov [rel prog_throttle_ticks], rax
    mov qword [rsp + M_NUMARG], 0
    mov qword [rsp + M_WARMUP], 0
    mov qword [rsp + M_ALGO_ARG], 0
    mov qword [rel b1_arg], 0
    mov qword [rel b2_arg], 0
    mov qword [rel curves_arg], 0
    mov qword [rel progress_enabled], 0
    mov qword [rel g_algo_mode], ALGO_AUTO
    mov qword [rel pb_attempt_seed], 1
    mov qword [rel pps_cache_b1], 0
    mov qword [rel ecm_sigma], 11
    lea rax, [rel json_buf]
    mov [rel buf_cursor], rax
    mov r14, 1
.arg_loop:
    cmp r14, r12
    jge .args_done
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_number_flag]
    call streq
    test eax, eax
    jnz .got_number
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_number_eq]
    mov r8d, 9
    call prefix_eq
    test eax, eax
    jnz .got_number_eq
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_warmup_flag]
    call streq
    test eax, eax
    jnz .got_warmup
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_warmup_eq]
    mov r8d, 9
    call prefix_eq
    test eax, eax
    jnz .got_warmup_eq
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_algo_flag]
    call streq
    test eax, eax
    jnz .got_algo
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_algo_eq]
    mov r8d, 7
    call prefix_eq
    test eax, eax
    jnz .got_algo_eq
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_b1_flag]
    call streq
    test eax, eax
    jnz .got_b1
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_b1_eq]
    mov r8d, 5
    call prefix_eq
    test eax, eax
    jnz .got_b1_eq
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_b2_flag]
    call streq
    test eax, eax
    jnz .got_b2
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_b2_eq]
    mov r8d, 5
    call prefix_eq
    test eax, eax
    jnz .got_b2_eq
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_curves_flag]
    call streq
    test eax, eax
    jnz .got_curves
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_curves_eq]
    mov r8d, 9
    call prefix_eq
    test eax, eax
    jnz .got_curves_eq
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_progress_flag]
    call streq
    test eax, eax
    jnz .got_prog
    mov rcx, [r13 + r14*8]
    lea rdx, [rel str_progress_eq]
    mov r8d, 11
    call prefix_eq
    test eax, eax
    jnz .got_prog_eq
    jmp .arg_next

  ; flag handlers
.got_number:
    lea rax, [r14 + 1]
    cmp rax, r12
    jge .arg_next
    inc r14
    mov rax, [r13 + r14*8]
    mov [rsp + M_NUMARG], rax
    jmp .arg_next
.got_number_eq:
    mov rax, [r13 + r14*8]
    lea rax, [rax + 9]
    mov [rsp + M_NUMARG], rax
    jmp .arg_next
.got_warmup:
    lea rax, [r14 + 1]
    cmp rax, r12
    jge .arg_next
    inc r14
    mov rcx, [r13 + r14*8]
    call strtoul_u64
    mov [rsp + M_WARMUP], rax
    jmp .arg_next
.got_warmup_eq:
    mov rcx, [r13 + r14*8]
    lea rcx, [rcx + 9]
    call strtoul_u64
    mov [rsp + M_WARMUP], rax
    jmp .arg_next
.got_algo:
    lea rax, [r14 + 1]
    cmp rax, r12
    jge .arg_next
    inc r14
    mov rax, [r13 + r14*8]
    mov [rsp + M_ALGO_ARG], rax
    jmp .arg_next
.got_algo_eq:
    mov rax, [r13 + r14*8]
    lea rax, [rax + 7]
    mov [rsp + M_ALGO_ARG], rax
    jmp .arg_next
.got_b1:
    lea rax, [r14 + 1]
    cmp rax, r12
    jge .arg_next
    inc r14
    mov rcx, [r13 + r14*8]
    call strtoul_u64
    mov [rel b1_arg], rax
    jmp .arg_next
.got_b1_eq:
    mov rcx, [r13 + r14*8]
    lea rcx, [rcx + 5]
    call strtoul_u64
    mov [rel b1_arg], rax
    jmp .arg_next
.got_b2:
    lea rax, [r14 + 1]
    cmp rax, r12
    jge .arg_next
    inc r14
    mov rcx, [r13 + r14*8]
    call strtoul_u64
    mov [rel b2_arg], rax
    jmp .arg_next
.got_b2_eq:
    mov rcx, [r13 + r14*8]
    lea rcx, [rcx + 5]
    call strtoul_u64
    mov [rel b2_arg], rax
    jmp .arg_next
.got_curves:
    lea rax, [r14 + 1]
    cmp rax, r12
    jge .arg_next
    inc r14
    mov rcx, [r13 + r14*8]
    call strtoul_u64
    mov [rel curves_arg], rax
    jmp .arg_next
.got_curves_eq:
    mov rcx, [r13 + r14*8]
    lea rcx, [rcx + 9]
    call strtoul_u64
    mov [rel curves_arg], rax
    jmp .arg_next
.got_prog:
    lea rax, [r14 + 1]
    cmp rax, r12
    jge .arg_next
    inc r14
    mov rcx, [r13 + r14*8]
    call strtoul_u64
    test rax, rax
    setnz al
    movzx eax, al
    mov [rel progress_enabled], rax
    jmp .arg_next
.got_prog_eq:
    mov rcx, [r13 + r14*8]
    lea rcx, [rcx + 11]
    call strtoul_u64
    test rax, rax
    setnz al
    movzx eax, al
    mov [rel progress_enabled], rax
    jmp .arg_next
.arg_next:
    inc r14
    jmp .arg_loop

.args_done:
    ; canonicalize --algo
    mov rcx, [rsp + M_ALGO_ARG]
    test rcx, rcx
    jz .algo_ok
    lea rdx, [rel str_pollard]
    call streq
    test eax, eax
    jnz .set_algo_pollard
    mov rcx, [rsp + M_ALGO_ARG]
    lea rdx, [rel str_pminus1]
    call streq
    test eax, eax
    jnz .set_algo_pm1
    mov rcx, [rsp + M_ALGO_ARG]
    lea rdx, [rel str_ecm]
    call streq
    test eax, eax
    jnz .set_algo_ecm
    mov qword [rel g_algo_mode], ALGO_AUTO
    jmp .algo_ok
.set_algo_pollard:
    mov qword [rel g_algo_mode], ALGO_POLLARD
    jmp .algo_ok
.set_algo_pm1:
    mov qword [rel g_algo_mode], ALGO_PMINUS1
    jmp .algo_ok
.set_algo_ecm:
    mov qword [rel g_algo_mode], ALGO_ECM
.algo_ok:
    ; clamp warmup to [0, 50]
    mov rax, [rsp + M_WARMUP]
    cmp rax, 50
    jbe .w_clamped
    mov eax, 50
    mov [rsp + M_WARMUP], rax
.w_clamped:
    ; pm1_B1_param for pminus1 mode
    mov rax, [rel b1_arg]
    test rax, rax
    jnz .pm1b_ok
    mov eax, PM1_DEFAULT_B1
.pm1b_ok:
    mov [rel pm1_B1_param], rax

    ; validate --number
    mov rsi, [rsp + M_NUMARG]
    test rsi, rsi
    jz .err_missing
    cmp byte [rsi], 0
    je .err_invalid
    mov rax, rsi
.val_loop:
    movzx ecx, byte [rax]
    test cl, cl
    jz .val_done
    cmp cl, '0'
    jb .err_invalid
    cmp cl, '9'
    ja .err_invalid
    inc rax
    jmp .val_loop
.val_done:
    mov rax, rsi
.skip_zero:
    cmp byte [rax], '0'
    jne .after_zero
    inc rax
    jmp .skip_zero
.after_zero:
    cmp byte [rax], 0
    je .err_small
    xor rcx, rcx
.cnt_dig:
    cmp byte [rax + rcx], 0
    je .cnt_dig_done
    inc rcx
    jmp .cnt_dig
.cnt_dig_done:
    mov [rsp + M_DIGITS], rcx
    cmp rcx, 128
    ja .err_digits
    lea rdi, [rel norm_num_buf]
    xor rdx, rdx
.cpy_norm:
    mov r8b, [rax + rdx]
    mov [rdi + rdx], r8b
    inc rdx
    cmp rdx, [rsp + M_DIGITS]
    jbe .cpy_norm
    lea rcx, [rel N_val]
    lea rdx, [rel norm_num_buf]
    call u512_from_dec
    lea rcx, [rel N_val]
    mov edx, 2
    call u512_cmp_u64
    cmp eax, 0
    jl .err_small

    ; build small-prime sieve (0..8000) and first 512 small primes
    lea rdi, [rel sp_sieve]
    xor eax, eax
    mov ecx, 1001
    cld
    rep stosq
    lea rdi, [rel sp_sieve + 2]
    mov al, 1
    mov ecx, 7999
    rep stosb
    xor r13d, r13d
    mov r14, 2
    lea r15, [rel sp_sieve]
.sieve_outer:
    cmp r14, 8000
    jg .sieve_done
    cmp byte [r15 + r14], 0
    je .sieve_next
    cmp r13, SMALL_TRIAL_N
    jge .sieve_mark
    lea rax, [rel small_primes]
    mov [rax + r13*8], r14
    inc r13
.sieve_mark:
    mov rdx, r14
    imul rdx, r14
.sieve_mark_lp:
    cmp rdx, 8000
    ja .sieve_next
    mov byte [r15 + rdx], 0
    add rdx, r14
    jmp .sieve_mark_lp
.sieve_next:
    inc r14
    jmp .sieve_outer
.sieve_done:
    ; initial global seeds/counters
    mov qword [rel pb_attempt_seed], 1
    mov qword [rel ecm_sigma], 11
    mov qword [rel prog_last_qpc], 0
    mov qword [rel warm_checksum], 0
    xor eax, eax
    mov [rel st_rhoSteps], rax
    mov [rel st_rhoAttempts], rax
    mov [rel st_gcdCalls], rax
    mov [rel st_mrTests], rax
    mov [rel st_trialDivisions], rax
    mov [rel st_pm1Hits], rax
    mov [rel st_pollardFinds], rax
    mov [rel st_ecmCurves], rax
    mov [rel st_ecmStage1Hits], rax
    mov [rel st_ecmStage2Hits], rax
    mov [rel st_maxB1Used], rax

    ; warmup loop (before official timer)
    xor r14d, r14d
.warm_loop:
    cmp r14, [rsp + M_WARMUP]
    jge .warm_done
    mov rax, r14
    and rax, 7
    lea rcx, [rel warmup_ptrs]
    mov rdx, [rcx + rax*8]
    lea rcx, [rsp + M_WS]
    call u512_from_dec
    lea rcx, [rsp + M_WS]
    call factorCore
    mov r10d, dword [rel warm_checksum]
    xor r8d, r8d
.wsum_loop:
    cmp r8, [rel factors_count]
    jae .wsum_done
    mov r9, r8
    shl r9, 6
    lea r11, [rel factors_buf]
    mov eax, [r11 + r9]
    and eax, 0xFFFF
    add r10d, eax
    inc r8
    jmp .wsum_loop
.wsum_done:
    mov dword [rel warm_checksum], r10d
    inc r14
    jmp .warm_loop
.warm_done:
    ; reset official stats and seeds so warmup does not perturb official run
    mov qword [rel pb_attempt_seed], 1
    mov qword [rel ecm_sigma], 11
    mov qword [rel prog_last_qpc], 0
    mov qword [rel ecm_work_count], 0
    xor eax, eax
    mov [rel st_rhoSteps], rax
    mov [rel st_rhoAttempts], rax
    mov [rel st_gcdCalls], rax
    mov [rel st_mrTests], rax
    mov [rel st_trialDivisions], rax
    mov [rel st_pm1Hits], rax
    mov [rel st_pollardFinds], rax
    mov [rel st_ecmCurves], rax
    mov [rel st_ecmStage1Hits], rax
    mov [rel st_ecmStage2Hits], rax
    mov [rel st_maxB1Used], rax
    call qpc_now
    mov [rel t_kernel_start], rax
    lea rcx, [rel N_val]
    call factorCore
    call qpc_now
    sub rax, [rel t_kernel_start]
    mov rcx, rax
    call ticks_to_ns
    test rax, rax
    jnz .kns_pos
    mov eax, 1
.kns_pos:
    mov [rsp + M_KNS], rax
    lea rcx, [rel N_val]
    call u512_bitlen
    mov [rsp + M_BITS], rax

    ; build final JSON
    lea rax, [rel json_buf]
    mov [rel buf_cursor], rax
    lea rcx, [rel json_p1]
    call buf_append_str
    lea rcx, [rel norm_num_buf]
    call buf_append_str
    lea rcx, [rel json_digits]
    call buf_append_str
    mov rcx, [rsp + M_DIGITS]
    call buf_append_u64
    lea rcx, [rel json_bits]
    call buf_append_str
    mov rcx, [rsp + M_BITS]
    call buf_append_u64
    lea rcx, [rel json_factors]
    call buf_append_str
    xor r14d, r14d
    mov r15, [rel factors_count]
.json_fac_loop:
    cmp r14, r15
    jge .json_fac_done
    test r14, r14
    jz .json_no_comma
    lea rcx, [rel json_comma]
    call buf_append_str
.json_no_comma:
    lea rcx, [rel json_dquote]
    call buf_append_str
    mov rax, r14
    shl rax, 6
    lea rcx, [rel factors_buf]
    add rcx, rax
    mov rdx, [rel buf_cursor]
    call u512_to_dec
    mov [rel buf_cursor], rax
    lea rcx, [rel json_dquote]
    call buf_append_str
    inc r14
    jmp .json_fac_loop
.json_fac_done:
    lea rcx, [rel json_after_factors]
    call buf_append_str
    mov rcx, [rel factors_count]
    call buf_append_u64
    lea rcx, [rel json_kns]
    call buf_append_str
    mov rcx, [rsp + M_KNS]
    call buf_append_u64
    lea rcx, [rel json_tns]
    call buf_append_str
    call qpc_now
    sub rax, [rel t_total_start]
    mov rcx, rax
    call ticks_to_ns
    cmp rax, [rsp + M_KNS]
    jae .tns_ok
    mov rax, [rsp + M_KNS]
.tns_ok:
    mov rcx, rax
    call buf_append_u64
    lea rcx, [rel json_warmup]
    call buf_append_str
    mov rcx, [rsp + M_WARMUP]
    call buf_append_u64
    lea rcx, [rel json_wc]
    call buf_append_str
    mov ecx, dword [rel warm_checksum]
    call buf_append_u64
    lea rcx, [rel json_rhoSteps]
    call buf_append_str
    mov rcx, [rel st_rhoSteps]
    call buf_append_u64
    lea rcx, [rel json_rhoAttempts]
    call buf_append_str
    mov rcx, [rel st_rhoAttempts]
    call buf_append_u64
    lea rcx, [rel json_gcdCalls]
    call buf_append_str
    mov rcx, [rel st_gcdCalls]
    call buf_append_u64
    lea rcx, [rel json_mrTests]
    call buf_append_str
    mov rcx, [rel st_mrTests]
    call buf_append_u64
    lea rcx, [rel json_trialDivisions]
    call buf_append_str
    mov rcx, [rel st_trialDivisions]
    call buf_append_u64
    lea rcx, [rel json_engine]
    call buf_append_str
    lea rcx, [rel json_algo]
    call buf_append_str
    mov rax, [rel g_algo_mode]
    lea rcx, [rel algo_str_tbl]
    mov rcx, [rcx + rax*8]
    call buf_append_str
    lea rcx, [rel json_algoused]
    call buf_append_str
    mov rax, [rel g_algo_mode]
    lea rcx, [rel al_used_tbl]
    mov rcx, [rcx + rax*8]
    call buf_append_str
    lea rcx, [rel json_optfeat]
    call buf_append_str
    mov rcx, [rel st_pm1Hits]
    call buf_append_u64
    lea rcx, [rel json_se_pollardFinds]
    call buf_append_str
    mov rcx, [rel st_pollardFinds]
    call buf_append_u64
    lea rcx, [rel json_se_ecmCurves]
    call buf_append_str
    mov rcx, [rel st_ecmCurves]
    call buf_append_u64
    lea rcx, [rel json_se_ecmStage1Hits]
    call buf_append_str
    mov rcx, [rel st_ecmStage1Hits]
    call buf_append_u64
    lea rcx, [rel json_se_ecmStage2Hits]
    call buf_append_str
    mov rcx, [rel st_ecmStage2Hits]
    call buf_append_u64
    lea rcx, [rel json_se_maxB1Used]
    call buf_append_str
    mov rcx, [rel st_maxB1Used]
    call buf_append_u64
    lea rcx, [rel json_end_obj]
    call buf_append_str
    lea rcx, [rel fmt_s]
    lea rdx, [rel json_buf]
    xor eax, eax
    call printf
    xor eax, eax
    FUNC_EPILOGUE

.err_missing:
    lea r12, [rel err_msg_missing]
    jmp .do_err
.err_invalid:
    lea r12, [rel err_msg_invalid]
    jmp .do_err
.err_digits:
    lea r12, [rel err_msg_digits]
    jmp .do_err
.err_small:
    lea r12, [rel err_msg_small]
.do_err:
    lea rax, [rel json_buf]
    mov [rel buf_cursor], rax
    lea rcx, [rel err_prefix]
    call buf_append_str
    mov rcx, r12
    call buf_append_str
    lea rcx, [rel err_suffix]
    call buf_append_str
    lea rcx, [rel fmt_s]
    lea rdx, [rel json_buf]
    xor eax, eax
    call printf
    mov eax, 1
    FUNC_EPILOGUE

section .note.GNU-stack noalloc noexec nowrite progbits


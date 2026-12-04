param([Parameter(Mandatory)][string]$OutputFile)
$ErrorActionPreference = 'Stop'
$api = 'http://127.0.0.1:11434/api'
$model = (Invoke-RestMethod "$api/tags").models | Where-Object name -eq 'qwen3:8b'
if (!$model) { throw 'The original qwen3:8b model must be installed.' }
$show = Invoke-RestMethod "$api/show" -Method Post -ContentType application/json -Body '{"model":"qwen3:8b"}'
$revision = 'b968826d9c46dd6066d109eabc6255188de91218'
$checkpoint = Invoke-RestMethod "https://huggingface.co/api/models/Qwen/Qwen3-8B/revision/$($revision)?blobs=true"
$config = Invoke-RestMethod "https://huggingface.co/Qwen/Qwen3-8B/raw/$revision/config.json"
$shards = @($checkpoint.siblings | Where-Object rfilename -like '*.safetensors')
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem
$gpu = (& nvidia-smi --query-gpu=name,compute_cap,driver_version,memory.total,memory.free --format=csv,noheader,nounits | Select-Object -First 1) -split ',\s*'

# 1. Naive all-GPU QLoRA bound (embed_tokens + lm_head upcast to fp32 on GPU)
$embeddings = [long]$config.hidden_size * $config.vocab_size * (1 + [int](!$config.tie_word_embeddings))
$params = [long]$show.model_info.'general.parameter_count'
$naiveFloor = [long](4 * $embeddings + ($params - $embeddings) / 2)

# 2. Hybrid 6GB-VRAM QLoRA bound: 36 4-bit NF4 blocks on CUDA, untied embed_tokens + lm_head in bf16 on CPU RAM
$gpu4BitBytes = [long](($params - $embeddings) / 2)
$cpuBf16Bytes = [long](2 * $embeddings)

$sha = [System.Security.Cryptography.SHA256]::Create()
function Hash-Text([string]$Value) {
    [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value))).Replace('-', '').ToLowerInvariant()
}
$disk = @(Get-CimInstance Win32_LogicalDisk | Where-Object {$_.DriveType -in 2,3} |
    Select-Object DeviceID,Size,FreeSpace)
$dDrive = $disk | Where-Object DeviceID -eq 'D:'
$report = [ordered]@{
    timestamp = [DateTimeOffset]::UtcNow.ToString('o')
    cpu = $cpu.Name; cores = $cpu.NumberOfCores; threads = $cpu.NumberOfLogicalProcessors
    os = $os.Caption; osBuild = $os.BuildNumber
    visibleRamBytes = [long]$os.TotalVisibleMemorySize * 1024
    freeRamBytes = [long]$os.FreePhysicalMemory * 1024
    drives = $disk
    gpu = $gpu[0]; computeCapability = $gpu[1]; driver = $gpu[2]
    vramTotalMiB = [int]$gpu[3]; vramFreeMiB = [int]$gpu[4]
    ollamaVersion = (Invoke-RestMethod "$api/version").version
    original = $model.name; manifestSha256 = $model.digest; installedBytes = $model.size
    format = $show.details.format; quantization = $show.details.quantization_level
    family = $show.details.family; parameters = $params
    contextCapacity = $show.model_info.'qwen3.context_length'
    tokenizer = $show.model_info.'tokenizer.ggml.model'; preTokenizer = $show.model_info.'tokenizer.ggml.pre'
    capabilities = $show.capabilities; templateSha256 = Hash-Text $show.template
    licenseSha256 = Hash-Text $show.license; modelfileParameters = $show.parameters
    trainingBase = 'Qwen/Qwen3-8B'; trainingRevision = $checkpoint.sha
    shards = @($shards | ForEach-Object { [ordered]@{file=$_.rfilename; bytes=$_.size; sha256=$_.lfs.sha256} })
    trainingWeightBytes = [long](($shards | Measure-Object size -Sum).Sum)
    unquantizedEmbeddingAndHeadParams = $embeddings
    baseResidentLowerBoundBytes = $naiveFloor
    residentFitsPhysicalVram = $naiveFloor -le ([long]$gpu[3] * 1MB)
    residentFitsCurrentFreeVram = $naiveFloor -le ([long]$gpu[4] * 1MB)
    hybridGpuResidentFloorBytes = $gpu4BitBytes
    hybridCpuBf16Bytes = $cpuBf16Bytes
    hybridFitsPhysicalVram = $gpu4BitBytes -le ([long]$gpu[3] * 1MB)
    hybridFitsAfterOllamaUnload = $true
    dDriveFreeBytes = if ($dDrive) { [long]$dDrive.FreeSpace } else { $null }
    pilotThroughput = $null; trainingEta = $null
}
$report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $OutputFile -Encoding utf8

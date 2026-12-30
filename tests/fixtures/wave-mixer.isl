domain WaveMixer {
  version: "1.0.0"
  design Controls { kind:"row" }
  design Phase { kind:"slider" label:"Phase (°)" min:"0" max:"360" initial:"90" parent:"Controls" }
  design Rate { kind:"slider" label:"Frequency (Hz)" min:"1" max:"6" initial:"3" parent:"Controls" }
  design Offset { kind:"calc" value:"Phase*pi/180" }
  design Peak { kind:"calc" value:"round(100*abs(cos(Offset/2)))" }
  design Plot { kind:"drawing" label:"Two sine waves over one second and their sum" }
  design Grid { kind:"line" parent:"Plot" x:"20+i*35" y:"16" x2:"20+i*35" y2:"144" repeat:"9" color:"#ADAEB9" }
  design Axis { kind:"line" parent:"Plot" x:"14" x2:"306" y:"80" y2:"80" color:"#ADAEB9" }
  design First { kind:"circle" parent:"Plot" repeat:"100" x:"20+280*i/99" y:"80-29*sin(i*Rate*2*pi/99)" r:"1.6" color:"#009C91" }
  design Second { kind:"circle" parent:"Plot" repeat:"100" x:"20+280*i/99" y:"80-29*sin(i*Rate*2*pi/99+Offset)" r:"1.6" color:"#EC8436" }
  design Mix { kind:"line" parent:"Plot" repeat:"99" x:"20+280*i/99" x2:"20+280*(i+1)/99" y:"80-58*cos(Offset/2)*sin(i*Rate*2*pi/99+Offset/2)" y2:"80-58*cos(Offset/2)*sin((i+1)*Rate*2*pi/99+Offset/2)" color:"#3573F5" }
  design Readout { kind:"text" label:"{Peak}% of maximum amplitude" emphasis:"large" }
  design Hint { kind:"text" label:"Blue shows the sum. At 180°, the two waves cancel." }
  design Presets { kind:"row" }
  design Align { kind:"button" label:"Align waves" target:"Phase" value:"0" parent:"Presets" }
  design Cancel { kind:"button" label:"Cancel out" target:"Phase" value:"180" parent:"Presets" }
}

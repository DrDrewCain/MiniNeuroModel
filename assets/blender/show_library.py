import bpy, json, math
from pathlib import Path
from mathutils import Euler, Vector
def add_library(base):
    manifest=json.loads((base/"models/manifest.json").read_text())["models"]
    scene=bpy.context.scene
    base_name="MiniMac · Complete library"
    root=bpy.data.collections.get(base_name)
    if root is None:
        root=bpy.data.collections.new(base_name)
        scene.collection.children.link(root)
    def group(title):
        child=root.children.get(title)
        if not child:
            child=bpy.data.collections.new(title)
            root.children.link(child)
        return child
    def label(title,x,y,z,sz,coll):
        font=bpy.data.curves.new(title,"FONT")
        font.body=title
        font.size=sz
        font.align_x="CENTER"
        font.align_y="CENTER"
        font.extrude=.003
        obj=bpy.data.objects.new(title,font)
        obj.location=(x,y,z)
        coll.objects.link(obj)
    existing={o["asset_name"] for o in root.all_objects if o.get("asset_name")}
    specs=sorted(manifest,key=lambda r: (r["theme"]!="field",r["theme"],r["family"],r["name"]))
    added=0
    for entry in specs:
        name=entry["name"]
        if name in existing:continue
        coll=group("Library · "+entry["theme"].title())
        with bpy.data.libraries.load(str(base/"blender"/"models"/(name+".blend")),link=False) as (src,dst):
            dst.objects=["MM_"+name+"_room"]
        obj=dst.objects[0]
        assert obj, name
        i=len(existing)+added
        x=31+(i%14)*4.15
        y=26-(i//14)*3.85
        obj.name="Sample · "+name
        obj["asset_name"]=name
        obj["dimensions_m"]=entry["box"]
        obj["materials"]=sorted(set(a["name"] for a in json.loads((base/"models"/entry["file"]).read_text())["parts"]))
        obj.location=(x,y,.2)
        obj.scale=(min(2.65,2.65/max(obj.dimensions)),)*3
        coll.objects.link(obj)
        label(name.replace("_"," "),x,y-1.55,.02,.215,coll)
        added+=1
    title="MINIMAC    /    "+str(len(existing)+added)+"    MODELS"
    header=next((o for o in root.objects if o.type=="FONT" and o.data.body.startswith("MINIMAC    /")),None)
    if header:
        header.data.body=title
    else:
        label(title,58,30,.02,1.25,root)
    area=next(a for a in bpy.context.screen.areas if a.type=="VIEW_3D")
    v=area.spaces.active
    v.shading.type="SOLID"
    v.shading.light="STUDIO"
    v.shading.color_type="VERTEX"
    v.shading.show_cavity=True
    v.shading.cavity_type="WORLD"
    reg=v.region_3d
    reg.view_location=Vector((58,8,.35))
    reg.view_rotation=Euler((math.radians(32),0.,0.)).to_quaternion()
    reg.view_perspective="ORTHO"
    reg.view_distance=54.
    area.tag_redraw()
    return {"scene":scene.name,"added":added,"models":sum(1 for o in root.all_objects if o.get("asset_name")),"total_objects":len(scene.objects)}


if __name__ == "__main__":
    print(add_library(Path(__file__).resolve().parents[1]))
